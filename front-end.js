const workerURL = "https://ibmyp-gemini-proxy.steve-altand.workers.dev/";
const maxChars = 4000;

let lastInteractionId = null; // conversation memory (only updated after a reply succeeds)
let isStreaming = false;
let currentController = null;
let conversationSourceId = null;
let revertingSource = false;
let messageSequence = 0;

const chatLog = document.getElementById("chat-log");
const userInput = document.getElementById("user-input");
const sendBtn = document.getElementById("send-btn");
const resetBtn = document.getElementById("reset-btn");
const sourceSelect = document.getElementById("source-select");
const charCount = document.getElementById("char-count");
const counter = document.querySelector(".character-counter");

/* userInput.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.isComposing) sendBtn.click();
}); */

function updateCharacterCount() {
        if (!charCount || !counter) return;
        const length = userInput.value.length;
        charCount.textContent = String(length);
        counter.classList.toggle("is-near-limit", length >= Math.floor(maxChars * 0.9) && length < maxChars);
        counter.classList.toggle("is-at-limit", length >= maxChars);
}

function scrollToBottom() {
	chatLog.scrollTop = chatLog.scrollHeight;
}

function addMessage(sender, text, role) {
  const wrapper = document.createElement("div");
  wrapper.className = `message message--${role}`;
  wrapper.id = `message-${++messageSequence}`;
  wrapper.dataset.role = role;

  const label = document.createElement("strong");
  label.textContent = `${sender}:`;

  const body = document.createElement("div");
  body.className = "message-body";
  body.textContent = text;

  wrapper.append(label, body);
  chatLog.appendChild(wrapper);
  scrollToBottom();
  return body;
}

function escapeHTML(s) {
	return s.replace(/[&<>"']/g, (c) => ({
		"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
	}[c]));
}

function renderMarkdown(src) {
    // If a CDN library failed to load, show safe plain text instead of crashing
    if (!window.marked || !window.DOMPurify || !window.katex) {
    	return escapeHTML(src).replace(/\n/g, "<br>");
    }

    const maths = [];

    const stash = (tex, display) => {
        maths.push({
            tex,
            display
        });
        return `@@MATH${maths.length - 1}@@`;
    };

    const withoutMath = src
        .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => stash(t, true))
        .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => stash(t, true))
        .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => stash(t, false))
        // Inline $...$ must start and end on a non-space and the closing $ can't be
        // followed by a digit, so "costs $5 and $10" is not mistaken for math
        .replace(
            /(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g,
            (_, pre, t) => pre + stash(t, false)
        );
	
    const html = window.DOMPurify.sanitize(
        window.marked.parse(withoutMath)
    );

    const withMath = html.replace(
        /@@MATH(\d+)@@/g,
        (match, i) => {
            const expression = maths[Number(i)];

            if (!expression) return match;

            return window.katex.renderToString(expression.tex, {
                displayMode: expression.display,
                throwOnError: false
            });
        }
    );

    // Sanitize the combined Markdown and KaTeX HTML too.
    return window.DOMPurify.sanitize(withMath);
}

// Parses one SSE block ("event: ...\ndata: {...}") into an object, or null
function parseSSEBlock(raw) {
	const data = raw
		.split(/\r?\n/)
		.filter((line) => line.startsWith("data:"))
		.map((line) => line.slice(5).trim())
		.join("\n");

	if (!data || data === "[DONE]") return null;
	try {
		return JSON.parse(data);
	} catch {
		console.warn("Could not parse SSE data:", data);
		return null;
	}
}

async function* readSSE(response, signal) {
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	try {
		while (true) {
			if (signal.aborted) throw new DOMException("Request cancelled", "AbortError");

			const { done, value } = await reader.read();
			if (done) break;

			buffer += decoder.decode(value, { stream: true });
			const blocks = buffer.split(/\r?\n\r?\n/);
			buffer = blocks.pop(); // incomplete tail waits for the next chunk

			for (const block of blocks) {
				const event = parseSSEBlock(block);
				if (event) yield event;
			}
		}

		// Flush anything left if the stream closed without a trailing blank line
		buffer += decoder.decode();
		if (buffer.trim()) {
			const event = parseSSEBlock(buffer);
			if (event) yield event;
		}
	} finally {
		try { 
			await reader.cancel();
		}
		catch {
			// stream might be already closed
		}
	}
}

function clearConversation() {
    if (currentController) currentController.abort();
    currentController = null;
    isStreaming = false;
    lastInteractionId = null;
    conversationSourceId = sourceSelect ? (sourceSelect.value || "") : "";
    chatLog.replaceChildren();
    userInput.value = "";
    sendBtn.disabled = false;
    sendBtn.removeAttribute("aria-busy");
    updateCharacterCount();
    userInput.focus();
}

userInput.addEventListener("input", updateCharacterCount);
userInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
                event.preventDefault();
                sendBtn.click();
        }
});

sendBtn.addEventListener("click", async () => {
  if (isStreaming) return;
  const text = userInput.value.trim();
  if (!text) {
    userInput.focus();
    return;
  }
  if (text.length > maxChars) {
    addMessage("StudyBot", `Please keep each message under ${maxChars.toLocaleString()} characters.`, "error");
    return;
  }

  const selectedSourceId = sourceSelect ? (sourceSelect.value || "") : "";
  if (conversationSourceId === null) conversationSourceId = selectedSourceId;
  if (selectedSourceId !== conversationSourceId && chatLog.querySelector(".message")) {
    addMessage("StudyBot", "Your selected textbook changed. Start a new chat before sending so references from different books do not get mixed.", "error");
    return;
  }

  addMessage("You", text, "user");
  userInput.value = "";
  updateCharacterCount();

  const selectedModel = window.StudyBotUI?.getSelectedModel?.() || "gemini-3.5-flash-lite";
  const payload = { input: text, stream: true, model: selectedModel };
  if (lastInteractionId) payload.previous_interaction_id = lastInteractionId;
  // Attach the PDF on the first turn only. previous_interaction_id carries the
  // existing conversation (including its document context) on follow-up turns.
  if (selectedSourceId && !lastInteractionId) payload.source_id = selectedSourceId;

  const controller = new AbortController();
  currentController = controller;
  isStreaming = true;
  sendBtn.disabled = true;
  sendBtn.setAttribute("aria-busy", "true");

  let aiBody = null;
  let fullText = "";
  let pendingId = null;
  let renderQueued = false;

  try {
    const response = await fetch(workerURL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}));
      const message = errorBody.error?.message || `The AI service returned HTTP ${response.status}.`;
      throw new Error(message);
    }

    aiBody = addMessage("StudyBot", "Thinking…", "assistant");
    const render = () => {
      renderQueued = false;
      if (!aiBody || !aiBody.isConnected) return;
      aiBody.innerHTML = renderMarkdown(fullText);
      scrollToBottom();
    };

    for await (const event of readSSE(response, controller.signal)) {
      const interactionId = event.interaction?.id ?? event.interaction_id;
      if (interactionId) pendingId = interactionId;
      if (event.event_type === "error" || event.error) {
        throw new Error(event.error?.message || "The AI service reported an error.");
      }
      if (event.event_type === "step.delta" && event.delta?.type === "text" && event.delta.text) {
        fullText += event.delta.text;
        if (!renderQueued) {
          renderQueued = true;
          requestAnimationFrame(render);
        }
      }
    }

    if (fullText) {
      render();
      if (pendingId) lastInteractionId = pendingId;
    } else if (aiBody) {
      aiBody.textContent = "The service finished without returning any answer text. Try again.";
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    console.error("StudyBot request failed:", error);
    if (aiBody && !fullText && aiBody.parentElement) aiBody.parentElement.remove();
    const message = error instanceof TypeError
      ? "Connection problem. Check your internet connection and try again."
      : error.message;
    addMessage("Error", message, "error");
  } finally {
    if (currentController === controller) {
      currentController = null;
      isStreaming = false;
      sendBtn.disabled = false;
      sendBtn.removeAttribute("aria-busy");
      userInput.focus();
    }
  }
});

resetBtn.addEventListener("click", clearConversation);

// A new source means a new conversation chain. This prevents a follow-up
// interaction from silently carrying context from the previous PDF.
if (sourceSelect) {
  sourceSelect.addEventListener("change", () => {
    const nextSource = sourceSelect.value || "";
    if (revertingSource) {
      conversationSourceId = nextSource;
      return;
    }

    const hasConversation = Boolean(chatLog.querySelector(".message")) || Boolean(lastInteractionId) || isStreaming;
    if (hasConversation && nextSource !== conversationSourceId) {
      const confirmed = window.confirm("Changing textbooks starts a new chat so the old textbook context is not mixed with the new one. Continue?");
      if (!confirmed) {
        revertingSource = true;
        sourceSelect.value = conversationSourceId || "";
        sourceSelect.dispatchEvent(new Event("change", { bubbles: true }));
        revertingSource = false;
        return;
      }
      clearConversation();
    }
    conversationSourceId = nextSource;
  });
}

updateCharacterCount();
