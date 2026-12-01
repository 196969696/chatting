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
  const paragraph = document.createElement("p");
  paragraph.id = id;
  paragraph.textContent = `${sender}: ${text}`;
  chatLog.appendChild(paragraph);
  chatLog.scrollTop = chatLog.scrollHeight;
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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await response.json();

    if (data.id && Array.isArray(data.steps) && data.steps.length > 0) {
      // Save the interaction ID for multi-turn memory
      lastInteractionId = data.id;

      // Find the last step with type "model_output"
      const modelStep = [...data.steps]
        .reverse()
        .find((step) => step.type === "model_output" && Array.isArray(step.content));

      // Extract text from the content array
      const textPart = modelStep?.content.find((item) => item.text);
      const reply = textPart ? textPart.text : "(No text returned)";

      addMessage("StudyBot", reply, "ai-msg");

    } else {
      console.error("Unexpected API Response:", data);
      const errMsg =
        data.error?.message || `Status: ${data.status || "No output returned"}`;
      addMessage("Error", errMsg, "error-msg");
    }
  } catch (err) {
    console.error("Network Error:", err);
    addMessage("Network Error", err.message, "error-msg");
  }
});

document.getElementById("reset-btn").addEventListener("click", () => {
  lastInteractionId = null;
  chatLog.innerHTML = "";
});
