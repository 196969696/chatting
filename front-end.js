const WORKER_URL = "https://ibmyp-gemini-proxy.steve-altand.workers.dev/";
let lastInteractionId = null;

const chatLog = document.getElementById("chat-log");
const userInput = document.getElementById("user-input");
userInput.addEventListener("keydown", (event) => {
	if (event.key === "Enter") {
		document.getElementById("send-btn").click();
	}
});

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
	chatLog.scrollTop = chatLog.scrollHeight;
	return body;
}
function renderMarkdown(src) {
	const maths = [];
	const stash = (tex, display) => {
		maths.push({ tex, display });
		return `@@MATH${maths.length - 1}@@`;
	};

	const withoutMath = src
		.replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => stash(t, true))
		.replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => stash(t, true))
		.replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => stash(t, false))
		.replace(/\$([^$\n]+?)\$/g, (_, t) => stash(t, false));

	const html = DOMPurify.sanitize(marked.parse(withoutMath));

	return html.replace(/@@MATH(\d+)@@/g, (_, i) =>
		katex.renderToString(maths[i].tex, {
			displayMode: maths[i].display,
			throwOnError: false,
		})
	);
}

async function* readSSE(response) {
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	while (true) {
		const {
			done,
			value
		} = await reader.read();
		if (done) break;

		buffer += decoder.decode(value, {
			stream: true
		});
		const events = buffer.split(/\r?\n\r?\n/);
		buffer = events.pop();

		for (const raw of events) {
			const data = raw
				.split(/\r?\n/)
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).trim())
				.join("\n");

			if (!data || data === "[DONE]") continue;
			try {
				yield JSON.parse(data);
			} catch {
				console.warn("Could not parse SSE data:", data);
			}
		}
	}
}

document.getElementById("send-btn").addEventListener("click", async () => {
	const text = userInput.value.trim();
	if (!text) return;

	addMessage("You", text, "user-msg");
	userInput.value = "";

	const payload = {
		model: "gemini-3.5-flash-lite",
		input: text,
		stream: true,
	};

	if (lastInteractionId) {
		payload.previous_interaction_id = lastInteractionId;
	}

	try {
		const response = await fetch(WORKER_URL, {
			method: "POST",
			headers: {
				"Content-Type": "application/json"
			},
			body: JSON.stringify(payload),
		});

		if (!response.ok) {
			const err = await response.json().catch(() => ({}));
			throw new Error(err.error?.message || `HTTP ${response.status}`);
		}

		const aiBody = addMessage("StudyBot", "", "ai-msg");
		let gotText = false;

		for await (const event of readSSE(response)) {
			console.log("SSE event:", event);

			const id = event.interaction?.id ?? event.interaction_id;
			if (id) lastInteractionId = id;

			const chunk = event.delta?.text;
		if (chunk) {
			fullText += chunk;
			aiBody.innerHTML = renderMarkdown(fullText);
			chatLog.scrollTop = chatLog.scrollHeight;
		}

			if (event.error) throw new Error(event.error.message || "Stream error");
		}

		if (!gotText) aiBody.textContent = "(No text returned)";
	} catch (err) {
		console.error("Network Error:", err);
		addMessage("Network Error", err.message, "error-msg");
	}
});

document.getElementById("reset-btn").addEventListener("click", () => {
	lastInteractionId = null;
	chatLog.innerHTML = "";
});