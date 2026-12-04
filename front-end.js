const WORKER_URL = "https://ibmyp-gemini-proxy.steve-altand.workers.dev/";

let lastInteractionId = null; // conversation memory (only updated after a reply succeeds)
let isStreaming = false;
let currentController = null;

const chatLog = document.getElementById("chat-log");
const userInput = document.getElementById("user-input");
const sendBtn = document.getElementById("send-btn");
const resetBtn = document.getElementById("reset-btn");

userInput.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.isComposing) sendBtn.click();
});

function scrollToBottom() {
	chatLog.scrollTop = chatLog.scrollHeight;
}

function addMessage(sender, text, id) {
	const wrapper = document.createElement("div");
	if (id) wrapper.id = id;
	wrapper.className = "message";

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
		maths.push({ tex, display });
		return `@@MATH${maths.length - 1}@@`;
	};

	const withoutMath = src
		.replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => stash(t, true))
		.replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => stash(t, true))
		.replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => stash(t, false))
		// Inline $...$ must start and end on a non-space and the closing $ can't be
		// followed by a digit, so "costs $5 and $10" is not mistaken for math
		.replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/g, (_, pre, t) => pre + stash(t, false));

	const html = DOMPurify.sanitize(marked.parse(withoutMath));

	return html.replace(/@@MATH(\d+)@@/g, (match, i) =>
		maths[i]
			? katex.renderToString(maths[i].tex, {
					displayMode: maths[i].display,
					throwOnError: false,
				})
			: match // stray placeholder text in the model's output: leave it alone
	);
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

async function* readSSE(response) {
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	try {
		while (true) {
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
		reader.cancel().catch(() => {});
	}
}

sendBtn.addEventListener("click", async () => {
	if (isStreaming) return;

	const text = userInput.value.trim();
	if (!text) return;

	addMessage("You", text, "user-msg");
	userInput.value = "";

	const payload = { input: text, stream: true };
	if (lastInteractionId) payload.previous_interaction_id = lastInteractionId;

	const controller = new AbortController();
	currentController = controller;
	isStreaming = true;
	sendBtn.disabled = true;

	// Declared INSIDE the handler, so every question starts with an empty reply
	let aiBody = null;
	let fullText = "";
	let pendingId = null;

	try {
		const response = await fetch(WORKER_URL, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
			signal: controller.signal,
		});

		if (!response.ok) {
			const err = await response.json().catch(() => ({}));
			let msg = err.error?.message || `HTTP ${response.status}`;
			if (payload.previous_interaction_id) {
				msg += " (If this keeps happening, press New Chat.)";
			}
			throw new Error(msg);
		}

		aiBody = addMessage("StudyBot", "Thinking…", "ai-msg");
		let renderQueued = false;

		const render = () => {
			renderQueued = false;
			aiBody.innerHTML = renderMarkdown(fullText);
			scrollToBottom();
		};

		for await (const event of readSSE(response)) {
			// interaction.created / .completed carry event.interaction.id,
			// interaction.status_update carries event.interaction_id
			const id = event.interaction?.id ?? event.interaction_id;
			if (id) pendingId = id;

			if (event.event_type === "error" || event.error) {
				throw new Error(event.error?.message || "The AI service reported an error.");
			}

			// Only real answer text: ignores thought summaries and other delta types
			if (
				event.event_type === "step.delta" &&
				event.delta?.type === "text" &&
				event.delta.text
			) {
				fullText += event.delta.text;
				// At most one re-render per animation frame
				if (!renderQueued) {
					renderQueued = true;
					requestAnimationFrame(render);
				}
			}
		}

		if (fullText) {
			render(); // final render so nothing is left out
			// Only continue the conversation from a reply that actually finished
			if (pendingId) lastInteractionId = pendingId;
		} else {
			aiBody.textContent = "(No text returned)";
		}
	} catch (err) {
		if (err.name === "AbortError") return; // user pressed New Chat
		console.error("Error:", err);
		// Remove the empty "Thinking…" bubble if nothing arrived
		if (aiBody && !fullText) aiBody.parentElement.remove();
		const msg = err instanceof TypeError
			? "Connection problem. Please check your internet and try again."
			: err.message;
		addMessage("Error", msg, "error-msg");
	} finally {
		// Only unlock if this request is still the current one
		if (currentController === controller) {
			isStreaming = false;
			currentController = null;
			sendBtn.disabled = false;
			userInput.focus();
		}
	}
});

resetBtn.addEventListener("click", () => {
	if (currentController) currentController.abort();
	currentController = null;
	isStreaming = false;
	sendBtn.disabled = false;
	lastInteractionId = null;
	chatLog.innerHTML = "";
	userInput.focus();
});