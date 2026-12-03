(() => {
  "use strict";

  const MAX_CHARS = 4000;
  const STORAGE_KEYS = {
    theme: "studybot-ui-theme-v1",
    model: "studybot-ui-model-v1",
    notes: "studybot-quick-notes-v1",
    source: "studybot-selected-source-v1",
  };

  const root = document.documentElement;
  const body = document.body;
  const chatStage = document.querySelector(".chat-stage");
  const chatLog = document.getElementById("chat-log");
  const userInput = document.getElementById("user-input");
  const sendButton = document.getElementById("send-btn");
  const resetButton = document.getElementById("reset-btn");
  const charCount = document.getElementById("char-count");
  const counter = document.querySelector(".character-counter");
  const modelChip = document.getElementById("active-model-chip");
  const sourceSelect = document.getElementById("source-select");
  const sourceStatus = document.getElementById("source-status");
  const activeSourceLabel = document.getElementById("active-source-label");
  const activeSourceSubtitle = document.getElementById("active-source-subtitle");
  const topbarSourceLabel = document.getElementById("topbar-source-label");

  function readStorage(key, fallback) {
    try {
      const value = window.localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (error) {
      console.warn(`StudyBot could not read local storage (${key}).`, error);
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (error) {
      console.warn(`StudyBot could not write local storage (${key}).`, error);
      return false;
    }
  }

  // Theme picker -------------------------------------------------------------
  const validThemes = new Set(["light", "dark", "colored"]);
  const themeButtons = Array.from(document.querySelectorAll("[data-theme-choice]"));

  function setTheme(theme, persist = true) {
    const safeTheme = validThemes.has(theme) ? theme : "light";
    root.dataset.theme = safeTheme;
    themeButtons.forEach((button) => {
      const selected = button.dataset.themeChoice === safeTheme;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    if (persist) writeStorage(STORAGE_KEYS.theme, safeTheme);
  }

  setTheme(readStorage(STORAGE_KEYS.theme, "light"), false);
  themeButtons.forEach((button) => {
    button.addEventListener("click", () => setTheme(button.dataset.themeChoice));
  });

  // Settings tabs ------------------------------------------------------------
  const tabs = Array.from(document.querySelectorAll("[data-panel-target]"));

  function activateTab(tab) {
    if (!tab) return;
    tabs.forEach((candidate) => {
      const selected = candidate === tab;
      candidate.classList.toggle("is-active", selected);
      candidate.setAttribute("aria-selected", String(selected));
      candidate.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(candidate.dataset.panelTarget);
      if (panel) panel.hidden = !selected;
    });
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      let nextIndex = index;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
      if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
      if (event.key === "Home") nextIndex = 0;
      if (event.key === "End") nextIndex = tabs.length - 1;
      activateTab(tabs[nextIndex]);
      tabs[nextIndex].focus();
    });
  });

  // Model selection is intentionally a local UI preference. worker.js remains
  // authoritative until the user wires this preference into the request body.
  const modelButtons = Array.from(document.querySelectorAll("[data-model]")); 
  let selectedModelId = "gemini-3.5-flash-lite";

  function setModel(model, persist = true) {
    const selectedButton = modelButtons.find((button) => button.dataset.model === model)
      || modelButtons[0];
    if (!selectedButton) return;
    selectedModelId = selectedButton.dataset.model;
    modelButtons.forEach((button) => {
      const selected = button === selectedButton;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });

    if (modelChip) modelChip.textContent = selectedButton.dataset.modelLabel || "Selected model";
    if (persist) writeStorage(STORAGE_KEYS.model, selectedButton.dataset.model);
    
    window.StudyBotUI = Object.freeze({
      getSelectedModel() {
    return selectedModelId;
  },
});
  }

  setModel(readStorage(STORAGE_KEYS.model, "gemini-3.5-flash-lite"), false);
  modelButtons.forEach((button) => {
    button.addEventListener("click", () => setModel(button.dataset.model));
  });


  // Source catalog -----------------------------------------------------------
  // The browser reads a small public manifest; the Worker independently
  // validates the chosen ID and loads the matching PDF from the fixed site.
  const NO_SOURCE_LABEL = "No textbook selected";
  let sourceCatalog = [];

  function updateSourceSummary() {
    if (!sourceSelect) return;
    const selected = sourceCatalog.find((source) => source.id === sourceSelect.value);
    if (selected) {
      if (activeSourceLabel) activeSourceLabel.textContent = selected.title;
      if (activeSourceSubtitle) activeSourceSubtitle.textContent = selected.subject
        ? `${selected.subject} · selected as the current reference`
        : "Selected as the current reference";
      if (topbarSourceLabel) topbarSourceLabel.textContent = selected.title;
    } else {
      if (activeSourceLabel) activeSourceLabel.textContent = NO_SOURCE_LABEL;
      if (activeSourceSubtitle) activeSourceSubtitle.textContent = "The assistant will answer without a textbook attachment.";
      if (topbarSourceLabel) topbarSourceLabel.textContent = "No reference";
    }
  }

  async function loadSourceCatalog() {
    if (!sourceSelect) return;
    sourceSelect.disabled = true;
    const generalOption = document.createElement("option");
    generalOption.value = "";
    generalOption.textContent = "No reference";
    sourceSelect.replaceChildren(generalOption);

    try {
      const response = await fetch("./references/manifest.json", {
        headers: { Accept: "application/json" },
        cache: "no-cache",
      });
      if (!response.ok) throw new Error(`Source list returned HTTP ${response.status}`);
      const manifest = await response.json();
      if (!Array.isArray(manifest)) throw new Error("The source manifest must be a JSON array.");

      const seen = new Set();
      sourceCatalog = manifest.filter((entry) => {
        const valid = entry &&
          typeof entry.id === "string" && /^[a-z0-9][a-z0-9-]{0,79}$/.test(entry.id) &&
          typeof entry.title === "string" && entry.title.trim().length > 0 &&
          typeof entry.file === "string" && /^[A-Za-z0-9._-]+\.pdf$/i.test(entry.file) &&
          !entry.file.includes("..") && !seen.has(entry.id);
        if (valid) seen.add(entry.id);
        return valid;
      });

      sourceCatalog.forEach((entry) => {
        const option = document.createElement("option");
        option.value = entry.id;
        option.textContent = entry.subject ? `${entry.subject} — ${entry.title}` : entry.title;
        sourceSelect.append(option);
      });

      const savedSource = readStorage(STORAGE_KEYS.source, "");
      sourceSelect.value = sourceCatalog.some((entry) => entry.id === savedSource) ? savedSource : "";
      sourceSelect.disabled = false;
      // Notify the chat engine that the restored source is now authoritative.
      // This avoids a race if someone starts a no-source chat while the manifest
      // is still loading and a saved textbook is restored a moment later.
      sourceSelect.dispatchEvent(new Event("change", { bubbles: true }));
      if (sourceCatalog.length) {
        if (sourceStatus) sourceStatus.textContent = `${sourceCatalog.length} source${sourceCatalog.length === 1 ? "" : "s"} available. Select one textbook at a time.`;
      } else {
        if (sourceStatus) sourceStatus.textContent = "No textbooks listed yet. Add a PDF and an entry to references/manifest.json.";
      }
    } catch (error) {
      console.warn("StudyBot could not load the source manifest.", error);
      sourceCatalog = [];
      sourceSelect.disabled = false;
      if (sourceStatus) sourceStatus.textContent = "Could not load references/manifest.json. Check the file path and serve the site over HTTP.";
      // Keep the general-knowledge option usable even if the manifest is missing.
    }

    updateSourceSummary();
  }

  if (sourceSelect) {
    sourceSelect.addEventListener("change", () => {
      writeStorage(STORAGE_KEYS.source, sourceSelect.value);
      updateSourceSummary();
    });
    loadSourceCatalog();
  }

  // Chat composer UI ---------------------------------------------------------
  function updateCharacterCount() {
    if (!userInput || !charCount || !counter) return;
    const length = userInput.value.length;
    charCount.textContent = String(length);
    counter.classList.toggle("is-near-limit", length >= Math.floor(MAX_CHARS * 0.9) && length < MAX_CHARS);
    counter.classList.toggle("is-at-limit", length >= MAX_CHARS);
  }

  if (userInput) {
    userInput.addEventListener("input", updateCharacterCount);
    updateCharacterCount();
  }

  // The chat engine clears .value programmatically, which does not dispatch an
  // input event. Re-count after its click handlers have completed.
  if (sendButton) {
    sendButton.addEventListener("click", () => window.requestAnimationFrame(updateCharacterCount));
  }
  if (resetButton) {
    resetButton.addEventListener("click", () => window.requestAnimationFrame(updateCharacterCount));
  }

  // Starter prompts fill the composer without sending automatically.
  document.querySelectorAll("[data-prompt]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!userInput) return;
      userInput.value = button.dataset.prompt || "";
      updateCharacterCount();
      userInput.focus();
    });
  });

  // Restore the empty-state welcome view after the existing chat code clears
  // the log; hide it as soon as a message wrapper is appended.
  function updateEmptyState() {
    if (!chatStage || !chatLog) return;
    chatStage.classList.toggle("has-messages", chatLog.querySelector(".message") !== null);
  }

  if (chatLog && chatStage) {
    const observer = new MutationObserver(updateEmptyState);
    observer.observe(chatLog, { childList: true, subtree: true });
    updateEmptyState();
  }

  // Destructive-action guard. This capture listener runs before the optional
  // front-end.js click handler, so cancelling the confirmation prevents reset.
  if (resetButton) {
    resetButton.addEventListener("click", (event) => {
      const confirmed = window.confirm("Start a new chat? This clears the conversation from the page.");
      if (!confirmed) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }

  // Mobile settings drawer ----------------------------------------------------
  const sidebarToggle = document.getElementById("sidebar-toggle");
  const sidebarClose = document.getElementById("sidebar-close");
  const sidebarBackdrop = document.getElementById("sidebar-backdrop");

  function setSidebarOpen(open) {
    body.classList.toggle("sidebar-open", open);
    if (sidebarBackdrop) sidebarBackdrop.hidden = !open;
    if (sidebarToggle) sidebarToggle.setAttribute("aria-expanded", String(open));
    if (open && sidebarClose) sidebarClose.focus();
    if (!open && sidebarToggle) sidebarToggle.focus();
  }

  if (sidebarToggle) sidebarToggle.addEventListener("click", () => setSidebarOpen(true));
  if (sidebarClose) sidebarClose.addEventListener("click", () => setSidebarOpen(false));
  if (sidebarBackdrop) sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && body.classList.contains("sidebar-open")) setSidebarOpen(false);
  });

  // Quick notes: localStorage is sufficient for this small, device-local text.
  const notesToggle = document.getElementById("notes-toggle");
  const notesPanel = document.getElementById("notes-panel");
  const notesInput = document.getElementById("notes-input");
  const notesStatus = document.getElementById("notes-status");
  const copyNotesButton = document.getElementById("copy-notes-btn");

  if (notesInput) {
    notesInput.value = readStorage(STORAGE_KEYS.notes, "");
    notesInput.addEventListener("input", () => {
      const saved = writeStorage(STORAGE_KEYS.notes, notesInput.value);
      if (notesStatus) {
        notesStatus.textContent = saved
          ? "Saved locally as you type"
          : "Storage unavailable — copy your notes to keep a backup";
      }
    });
  }

  if (notesToggle && notesPanel) {
    notesToggle.addEventListener("click", () => {
      const open = notesToggle.getAttribute("aria-expanded") !== "true";
      notesToggle.setAttribute("aria-expanded", String(open));
      notesPanel.hidden = !open;
      if (open && notesInput) notesInput.focus();
    });
  }

  if (copyNotesButton && notesInput) {
    copyNotesButton.addEventListener("click", async () => {
      const text = notesInput.value;
      if (!text) {
        if (notesStatus) notesStatus.textContent = "There are no notes to copy yet.";
        return;
      }

      try {
        await navigator.clipboard.writeText(text);
        if (notesStatus) notesStatus.textContent = "Copied to clipboard.";
      } catch (error) {
        // Clipboard access may be blocked on non-secure origins.
        notesInput.focus();
        notesInput.select();
        const copied = document.execCommand && document.execCommand("copy");
        if (notesStatus) notesStatus.textContent = copied
          ? "Copied to clipboard."
          : "Select the text and copy it manually.";
      }
    });
  }
})();
