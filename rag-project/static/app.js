(function enableApiAuthentication() {
  const originalFetch = window.fetch.bind(window);


  async function getAccessToken() {
    let token = sessionStorage.getItem("localRagAccessToken");
    if (token) return token;
    window.location.replace("/login");
    throw new Error("Sign in is required to use Local RAG Studio.");

  }

  window.fetch = async (input, init = {}) => {
    const requestUrl = new URL(typeof input === "string" ? input : input.url, window.location.href);
    if (!requestUrl.pathname.startsWith("/api/") || requestUrl.pathname === "/api/auth/login") {
      return originalFetch(input, init);
    }
    const token = await getAccessToken();
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    headers.set("Authorization", `Bearer ${token}`);
    let response = await originalFetch(input, { ...init, headers });
    if (response.status === 401) {
      sessionStorage.removeItem("localRagAccessToken");
      sessionStorage.removeItem("localRagRole");
      window.location.replace("/login?expired=1");
    }
    return response;
  };
})();

const state = {
  provider: "ollama",
  busy: false,
  status: null,
  chatAbortController: null,
};

const els = {
  sidebar: document.getElementById("sidebar"),
  toggleSidebarBtn: document.getElementById("toggleSidebarBtn"),
  newChatBtn: document.getElementById("newChatBtn"),
  logoutBtn: document.getElementById("logoutBtn"),
  ollamaStatusPill: document.getElementById("ollamaStatusPill"),
  ollamaStatusText: document.getElementById("ollamaStatusText"),
  donutSegments: document.getElementById("donutSegments"),
  chunkCountNum: document.getElementById("chunkCountNum"),
  embedModelVal: document.getElementById("embedModelVal"),
  chunkWindowVal: document.getElementById("chunkWindowVal"),
  docTypeLegend: document.getElementById("docTypeLegend"),
  docCountBadge: document.getElementById("docCountBadge"),
  docsList: document.getElementById("docsList"),
  docUploadInput: document.getElementById("docUploadInput"),
  uploadDocBtn: document.getElementById("uploadDocBtn"),
  adminOnlyNote: document.getElementById("adminOnlyNote"),
  reindexBtn: document.getElementById("reindexBtn"),
  mcpToolsList: document.getElementById("mcpToolsList"),
  ollamaModelTag: document.getElementById("ollamaModelTag"),
  useRagToggle: document.getElementById("useRagToggle"),
  useMcpToggle: document.getElementById("useMcpToggle"),
  topKSelect: document.getElementById("topKSelect"),
  toggleInspectorBtn: document.getElementById("toggleInspectorBtn"),
  workspaceBody: document.getElementById("workspaceBody") || document.querySelector(".workspace-body"),
  chatStream: document.getElementById("chatStream"),
  heroState: document.getElementById("heroState"),
  chatForm: document.getElementById("chatForm"),
  questionInput: document.getElementById("questionInput"),
  sendBtn: document.getElementById("sendBtn"),
  vectorSearchForm: document.getElementById("vectorSearchForm"),
  vectorSearchInput: document.getElementById("vectorSearchInput"),
  chunksList: document.getElementById("chunksList"),
  chunksCountMeta: document.getElementById("chunksCountMeta"),
  docModal: document.getElementById("docModal"),
  docModalTitle: document.getElementById("docModalTitle"),
  docModalSize: document.getElementById("docModalSize"),
  docModalBody: document.getElementById("docModalBody"),
  docSearchInput: document.getElementById("docSearchInput"),
  docMatchCount: document.getElementById("docMatchCount"),
  viewOriginalDocBtn: document.getElementById("viewOriginalDocBtn"),
  copyDocBtn: document.getElementById("copyDocBtn"),
  closeDocModalBtn: document.getElementById("closeDocModalBtn"),
  toastContainer: document.getElementById("toastContainer"),
};

function showToast(message, isError = false) {
  const toast = document.createElement("div");
  toast.className = `toast${isError ? " error" : ""}`;
  toast.textContent = message;
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 3800);
}

function applyRolePermissions(role) {
  const canManageKnowledgeBase = role === "admin";
  els.docUploadInput.disabled = !canManageKnowledgeBase;
  els.reindexBtn.disabled = !canManageKnowledgeBase;
  els.uploadDocBtn.setAttribute("aria-disabled", String(!canManageKnowledgeBase));
  els.uploadDocBtn.title = canManageKnowledgeBase
    ? "Upload a document to the knowledge base"
    : "Admin access is required to upload documents";
  els.reindexBtn.title = canManageKnowledgeBase
    ? "Rebuild ChromaDB vector index"
    : "Admin access is required to re-index documents";
  els.adminOnlyNote.hidden = canManageKnowledgeBase;
}

window.addEventListener("localrag:role", (event) => applyRolePermissions(event.detail.role));
applyRolePermissions(sessionStorage.getItem("localRagRole"));

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatMarkdownLight(text) {
  const escaped = escapeHtml(text);
  const withCodeBlocks = escaped.replace(
    /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g,
    (_, _lang, code) => `<pre><code>${code.trimEnd()}</code></pre>`
  );
  const withInline = withCodeBlocks
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");
  return withInline;
}

function renderTelemetryDonut(docs, chunksCount) {
  els.chunkCountNum.textContent = chunksCount;
  const counts = { pdf: 0, md: 0, txt: 0, png: 0, jpg: 0, jpeg: 0, webp: 0 };
  for (const doc of docs) {
    if (counts[doc.ext] !== undefined) counts[doc.ext] += 1;
  }

  const colors = {
    pdf: "#B85042",
    md: "#641F32",
    txt: "#3D6B4F",
    png: "#5B7FA6",
    jpg: "#5B7FA6",
    jpeg: "#5B7FA6",
    webp: "#5B7FA6",
  };

  const total = docs.length || 1;
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  els.donutSegments.innerHTML = "";
  els.docTypeLegend.innerHTML = "";

  for (const [ext, count] of Object.entries(counts)) {
    if (count === 0) continue;
    const len = (count / total) * circumference;
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", "44");
    circle.setAttribute("cy", "44");
    circle.setAttribute("r", String(radius));
    circle.setAttribute("fill", "none");
    circle.setAttribute("stroke", colors[ext]);
    circle.setAttribute("stroke-width", "7");
    circle.setAttribute("stroke-dasharray", `${len} ${circumference - len}`);
    circle.setAttribute("stroke-dashoffset", String(-offset));
    circle.setAttribute("stroke-linecap", "round");
    els.donutSegments.appendChild(circle);
    offset += len;
  }

  // Group jpg/jpeg/webp as "img" for the legend display
  const legendCounts = {
    pdf: counts.pdf,
    md: counts.md,
    txt: counts.txt,
    img: counts.png + counts.jpg + counts.jpeg + counts.webp,
  };
  const legendColors = { pdf: "#B85042", md: "#641F32", txt: "#3D6B4F", img: "#5B7FA6" };

  for (const [ext, count] of Object.entries(legendCounts)) {
    if (count === 0) continue;
    const tag = document.createElement("span");
    tag.className = "legend-tag";
    tag.innerHTML = `<span class="legend-dot" style="background:${legendColors[ext]}"></span>.${ext} (${count})`;
    els.docTypeLegend.appendChild(tag);
  }
}

function renderDocsList(docs) {
  els.docCountBadge.textContent = docs.length;
  els.docsList.innerHTML = "";
  if (docs.length === 0) {
    els.docsList.innerHTML = `<div class="meta-k" style="padding:6px 4px;">No documents in docs/</div>`;
    return;
  }

  for (const doc of docs) {
    const row = document.createElement("div");
    row.className = "doc-item";
    const openButton = document.createElement("button");
    openButton.className = "doc-open";
    openButton.type = "button";
    openButton.title = `Open ${doc.name}`;
    openButton.innerHTML = `
      <span class="doc-item-left">
        <span class="doc-ext ${escapeHtml(doc.ext)}">${escapeHtml(doc.ext)}</span>
        <span class="doc-name">${escapeHtml(doc.name)}</span>
      </span>
      <span class="doc-size">${formatBytes(doc.size_bytes)}</span>
    `;
    openButton.addEventListener("click", () => openDocModal(doc.name));
    row.appendChild(openButton);
    if (sessionStorage.getItem("localRagRole") === "admin") {
      const deleteButton = document.createElement("button");
      deleteButton.className = "doc-delete-btn";
      deleteButton.type = "button";
      deleteButton.title = `Remove ${doc.name}`;
      deleteButton.setAttribute("aria-label", `Remove ${doc.name}`);
      deleteButton.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2m2 0-.7 10H6.7L6 6m2.5 3v4m3-4v4" /></svg>`;
      deleteButton.addEventListener("click", () => removeDocument(doc.name));
      row.appendChild(deleteButton);
    }
    els.docsList.appendChild(row);
  }
}

async function removeDocument(filename) {
  if (sessionStorage.getItem("localRagRole") !== "admin") {
    showToast("Only an admin can remove documents.", true);
    return;
  }
  if (!window.confirm(`Remove “${filename}” from the knowledge base? Its indexed passages will also be deleted.`)) return;
  try {
    const encoded = filename.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(`/api/docs/${encoded}`, { method: "DELETE" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 405) {
        showToast("Restart Local RAG Studio to load document removal support.", true);
        return;
      }
      if (response.status === 403) {
        showToast("Only an admin can remove documents. Sign out and use an admin account.", true);
        return;
      }
      showToast(data.error || data.detail || "Could not remove the document.", true);
      return;
    }
    renderDocsList(data.docs || []);
    renderTelemetryDonut(data.docs || [], data.chunks_count ?? 0);
    if (currentDocFilename === filename) els.docModal.hidden = true;
    showToast(`Removed ${filename} and its indexed passages.`);
  } catch {
    showToast("Document removal failed.", true);
  }
}

function renderMcpTools(tools) {
  els.mcpToolsList.innerHTML = "";
  for (const name of tools) {
    const chip = document.createElement("span");
    chip.className = "tool-chip";
    chip.textContent = name;
    els.mcpToolsList.appendChild(chip);
  }
}

async function fetchStatus() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    state.status = data;

    const online = Boolean(data.ollama?.reachable);
    els.ollamaStatusPill.className = `status-pill ${online ? "online" : "offline"}`;
    els.ollamaStatusText.textContent = online ? "Ollama Ready" : "Ollama Offline";

    els.embedModelVal.textContent = data.ollama?.embed_model || "—";
    els.chunkWindowVal.textContent = `${data.rag?.chunk_size || 500} / ${data.rag?.chunk_overlap || 100}`;
    els.ollamaModelTag.textContent = data.ollama?.chat_model || "llama3.2";

    const mcpServerEl = document.getElementById("mcpServerVal");
    if (mcpServerEl) mcpServerEl.textContent = data.mcp_server || "—";

    renderDocsList(data.docs || []);
    renderTelemetryDonut(data.docs || [], data.rag?.chunks_count ?? 0);
    renderMcpTools(data.mcp_tools || []);
  } catch (err) {
    showToast("Failed to load server status", true);
  }
}

function renderChunks(chunks) {
  els.chunksList.innerHTML = "";
  if (!chunks || chunks.length === 0) {
    els.chunksCountMeta.textContent = `Live ChromaDB similarity retrieval (Top-K = ${els.topKSelect.value})`;
    els.chunksList.innerHTML = `
      <div class="inspector-empty">
        <p>No vector chunks matched or RAG was disabled for this query.</p>
      </div>
    `;
    return;
  }

  els.chunksCountMeta.textContent = `Showing ${chunks.length} chunk${chunks.length === 1 ? "" : "s"} (Top-K = ${els.topKSelect.value})`;

  const r = 9;
  const circ = 2 * Math.PI * r;

  for (const chunk of chunks) {
    // Chroma L2/cosine distance -> bounded visual similarity score
    const similarity = Math.max(0, Math.min(100, Math.round(100 / (1 + chunk.distance * 0.5))));
    const dashOffset = circ - (similarity / 100) * circ;

    const card = document.createElement("div");
    card.className = "chunk-card";
    card.innerHTML = `
      <div class="chunk-head">
        <span class="chunk-source mono" title="Click to read ${escapeHtml(chunk.source)}">${escapeHtml(chunk.source)} #${chunk.chunk_index}</span>
        <span class="chunk-score-wrap" title="L2 distance: ${chunk.distance}">
          <svg class="score-ring" viewBox="0 0 24 24">
            <circle class="score-ring-bg" cx="12" cy="12" r="${r}" />
            <circle class="score-ring-fg" cx="12" cy="12" r="${r}" stroke-dasharray="${circ}" stroke-dashoffset="${dashOffset}" />
          </svg>
          <span class="score-label mono">${similarity}%</span>
        </span>
      </div>
      <p class="chunk-text">${escapeHtml(chunk.text)}</p>
    `;
    card.querySelector(".chunk-source").addEventListener("click", () => openDocModal(chunk.source));
    els.chunksList.appendChild(card);
  }
}

function appendMessage(role, htmlContent, meta = null) {
  if (els.heroState) {
    els.heroState.style.display = "none";
  }
  const wrapper = document.createElement("div");
  wrapper.className = `msg ${role}`;

  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.innerHTML = htmlContent;
  wrapper.appendChild(bubble);

  if (meta) {
    const footer = document.createElement("div");
    footer.className = "msg-footer";

    if (meta.sources && meta.sources.length > 0) {
      for (const src of meta.sources) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "source-pill";
        pill.textContent = src;
        pill.title = `Open ${src}`;
        pill.addEventListener("click", () => openDocModal(src));
        footer.appendChild(pill);
      }
    }

    const info = document.createElement("span");
    info.className = "mono";
    info.textContent = `${meta.provider}/${meta.model} · ${meta.latency_ms}ms`;
    footer.appendChild(info);
    wrapper.appendChild(footer);
  }

  els.chatStream.appendChild(wrapper);
  els.chatStream.scrollTop = els.chatStream.scrollHeight;
  return wrapper;
}

async function sendQuestion(question) {
  const trimmed = question.trim();
  if (!trimmed || state.busy) return;

  state.busy = true;
  state.chatAbortController = new AbortController();
  els.sendBtn.disabled = true;
  els.questionInput.value = "";
  els.questionInput.style.height = "auto";

  appendMessage("user", escapeHtml(trimmed));

  // Create the assistant bubble immediately — we'll stream into it
  if (els.heroState) els.heroState.style.display = "none";
  const wrapper = document.createElement("div");
  wrapper.className = "msg assistant";
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble";
  bubble.innerHTML = `<div class="typing-dots"><span></span><span></span><span></span></div>`;
  wrapper.appendChild(bubble);
  els.chatStream.appendChild(wrapper);
  els.chatStream.scrollTop = els.chatStream.scrollHeight;

  let rawText = "";
  let firstToken = true;

  try {
    const res = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: state.chatAbortController.signal,
      body: JSON.stringify({
        question: trimmed,
        provider: state.provider,
        use_rag: els.useRagToggle.checked,
        use_mcp: els.useMcpToggle.checked,
        top_k: Number(els.topKSelect.value),
      }),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      bubble.innerHTML = `<span style="color:#fda4af;">${escapeHtml(data.error || "Request failed.")}</span>`;
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop(); // keep incomplete last line

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        let frame;
        try { frame = JSON.parse(line.slice(6)); } catch { continue; }

        if (frame.type === "delta") {
          if (firstToken) {
            bubble.innerHTML = "";
            firstToken = false;
          }
          rawText += frame.delta;
          bubble.innerHTML = formatMarkdownLight(rawText);
          els.chatStream.scrollTop = els.chatStream.scrollHeight;

        } else if (frame.type === "done") {
          // Render final formatted text and attach footer
          bubble.innerHTML = formatMarkdownLight(rawText);

          const footer = document.createElement("div");
          footer.className = "msg-footer";
          if (frame.sources && frame.sources.length > 0) {
            for (const src of frame.sources) {
              const pill = document.createElement("button");
              pill.type = "button";
              pill.className = "source-pill";
              pill.textContent = src;
              pill.title = `Open ${src}`;
              pill.addEventListener("click", () => openDocModal(src));
              footer.appendChild(pill);
            }
          }
          const info = document.createElement("span");
          info.className = "mono";
          info.textContent = `${frame.provider}/${frame.model} · ${frame.latency_ms}ms`;
          footer.appendChild(info);
          wrapper.appendChild(footer);

          renderChunks(frame.chunks || []);
          els.chatStream.scrollTop = els.chatStream.scrollHeight;

        } else if (frame.type === "error") {
          bubble.innerHTML = `<span style="color:#fda4af;">${escapeHtml(frame.error || "An error occurred.")}</span>`;
        }
      }
    }

  } catch (err) {
    if (err.name === "AbortError") {
      if (rawText) bubble.innerHTML = formatMarkdownLight(rawText) + `<span class="mono" style="opacity:.5"> [stopped]</span>`;
      else bubble.innerHTML = `<span style="opacity:.5">Stopped.</span>`;
    } else {
      bubble.innerHTML = `<span style="color:#fda4af;">Network error reaching server.</span>`;
    }
  } finally {
    state.chatAbortController = null;
    state.busy = false;
    els.sendBtn.disabled = false;
    els.questionInput.focus();
  }
}

let currentDocRawText = "";
let currentDocFilename = "";

function renderDocModalContent(query = "") {
  const raw = currentDocRawText || "(Empty document)";
  if (!query) {
    els.docModalBody.textContent = raw;
    els.docMatchCount.textContent = "";
    return;
  }
  const safeQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(safeQuery, "gi");
  let count = 0;
  const escaped = escapeHtml(raw).replace(regex, (m) => {
    count += 1;
    return `<mark>${m}</mark>`;
  });
  els.docModalBody.innerHTML = escaped;
  els.docMatchCount.textContent = `${count} match${count === 1 ? "" : "es"}`;
}

async function openDocModal(filename) {
  try {
    const encoded = filename.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(`/api/docs/${encoded}`);
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "Could not open document", true);
      return;
    }
    els.docModalTitle.textContent = data.name;
    els.docModalSize.textContent = formatBytes(data.size_bytes);
    currentDocFilename = filename;
    currentDocRawText = data.content || "";
    els.docSearchInput.value = "";
    renderDocModalContent("");
    els.docModal.hidden = false;
  } catch {
    showToast("Failed to load document", true);
  }
}

els.viewOriginalDocBtn.addEventListener("click", async () => {
  if (!currentDocFilename) return;
  const previewWindow = window.open("about:blank", "_blank");
  if (!previewWindow) {
    showToast("Allow pop-ups to view the original file.", true);
    return;
  }
  previewWindow.opener = null;
  try {
    const encoded = currentDocFilename.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(`/api/docs-original/${encoded}`);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Could not open the original file.");
    }
    const objectUrl = URL.createObjectURL(await response.blob());
    previewWindow.location.replace(objectUrl);
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 300000);
  } catch (error) {
    previewWindow.close();
    showToast(error.message || "Could not open the original file.", true);
  }
});

els.docSearchInput.addEventListener("input", () => {
  renderDocModalContent(els.docSearchInput.value.trim());
});

els.copyDocBtn.addEventListener("click", async () => {
  if (!currentDocRawText) return;
  try {
    await navigator.clipboard.writeText(currentDocRawText);
    showToast("Copied extracted text to clipboard");
  } catch {
    showToast("Could not copy to clipboard", true);
  }
});

// Event Listeners
els.toggleInspectorBtn.addEventListener("click", () => {
  const closed = els.workspaceBody.classList.toggle("inspector-closed");
  els.toggleInspectorBtn.classList.toggle("active", !closed);
  // Clear any inline resize width so CSS takes over
  if (closed) els.workspaceBody.style.gridTemplateColumns = "";
});

els.toggleSidebarBtn.addEventListener("click", () => {
  els.sidebar.classList.toggle("open");
});

els.newChatBtn.addEventListener("click", () => {
  if (state.chatAbortController) {
    state.chatAbortController.abort();
    state.chatAbortController = null;
  }
  state.busy = false;
  els.sendBtn.disabled = false;
  els.chatStream.querySelectorAll(".msg").forEach((m) => m.remove());
  if (els.heroState) els.heroState.style.display = "";
  els.vectorSearchInput.value = "";
  renderChunks([]);
  els.sidebar.classList.remove("open");
  els.questionInput.focus();
  showToast("Opened a new chat");
  fetch("/api/reset", { method: "POST" }).catch(() => {});
});

els.logoutBtn.addEventListener("click", () => {
  sessionStorage.removeItem("localRagAccessToken");
  sessionStorage.removeItem("localRagRole");
  window.location.replace("/login");
});

els.reindexBtn.addEventListener("click", async () => {
  if (sessionStorage.getItem("localRagRole") !== "admin") {
    showToast("Only an admin can re-index documents.", true);
    return;
  }
  els.reindexBtn.classList.add("spinning");
  try {
    const res = await fetch("/api/reindex", { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.detail || data.error || "Re-index failed", true);
      return;
    }
    renderDocsList(data.docs || []);
    renderTelemetryDonut(data.docs || [], data.chunks_count ?? 0);
    showToast(`Re-indexed ${data.chunks_count} chunks`);
  } catch {
    showToast("Re-index request failed", true);
  } finally {
    els.reindexBtn.classList.remove("spinning");
  }
});

els.docUploadInput.addEventListener("change", async () => {
  if (sessionStorage.getItem("localRagRole") !== "admin") {
    els.docUploadInput.value = "";
    showToast("Only an admin can upload documents.", true);
    return;
  }
  const file = els.docUploadInput.files?.[0];
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  els.reindexBtn.classList.add("spinning");
  showToast(`Uploading ${file.name}…`);
  try {
    const res = await fetch("/api/docs/upload", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.detail || data.error || "Upload failed", true);
      return;
    }
    renderDocsList(data.docs || []);
    renderTelemetryDonut(data.docs || [], data.chunks_count ?? 0);
    showToast(
      data.reindex_error
        ? `Uploaded ${data.filename}, but re-index failed`
        : `Uploaded & indexed ${data.filename} (${data.chunks_count} chunks)`
    );
  } catch {
    showToast("Upload failed", true);
  } finally {
    els.docUploadInput.value = "";
    els.reindexBtn.classList.remove("spinning");
  }
});

els.topKSelect.addEventListener("change", () => {
  const q = els.vectorSearchInput.value.trim();
  if (q) {
    els.vectorSearchForm.requestSubmit();
  } else {
    els.chunksCountMeta.textContent = `Top-K updated to ${els.topKSelect.value} chunks`;
  }
});

els.vectorSearchForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const query = els.vectorSearchInput.value.trim();
  if (!query) return;
  try {
    const res = await fetch("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, top_k: Number(els.topKSelect.value) }),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error || "Search failed", true);
      return;
    }
    renderChunks(data.chunks || []);
  } catch {
    showToast("Vector search failed", true);
  }
});

els.chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendQuestion(els.questionInput.value);
});

els.questionInput.addEventListener("input", () => {
  els.questionInput.style.height = "auto";
  els.questionInput.style.height = `${Math.min(els.questionInput.scrollHeight, 150)}px`;
});

els.questionInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendQuestion(els.questionInput.value);
  }
});

document.querySelectorAll(".starter-card").forEach((card) => {
  card.addEventListener("click", () => {
    const prompt = card.getAttribute("data-prompt");
    if (prompt) sendQuestion(prompt);
  });
});

els.closeDocModalBtn.addEventListener("click", () => {
  els.docModal.hidden = true;
});

els.docModal.addEventListener("click", (e) => {
  if (e.target === els.docModal) els.docModal.hidden = true;
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.docModal.hidden) {
    els.docModal.hidden = true;
  }
});

function initPanelResizers() {
  const sidebarResizer = document.getElementById("sidebarResizer");
  const inspectorResizer = document.getElementById("inspectorResizer");
  const root = document.documentElement;
  const savedSidebarWidth = Number(localStorage.getItem("localRagSidebarWidth"));
  if (savedSidebarWidth >= 220 && savedSidebarWidth <= 480) {
    root.style.setProperty("--sidebar-w", `${savedSidebarWidth}px`);
  }

  function attachDrag(handle, onMove) {
    if (!handle) return;
    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      handle.classList.add("dragging");
      document.body.style.cursor = "col-resize";
      const move = (ev) => onMove(ev.clientX);
      const up = () => {
        handle.classList.remove("dragging");
        document.body.style.cursor = "";
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    });
  }

  attachDrag(sidebarResizer, (x) => {
    const w = Math.max(220, Math.min(480, x));
    root.style.setProperty("--sidebar-w", `${w}px`);
    localStorage.setItem("localRagSidebarWidth", String(w));
  });

  attachDrag(inspectorResizer, (x) => {
    const w = Math.max(260, Math.min(560, window.innerWidth - x));
    root.style.setProperty("--inspector-w", `${w}px`);
  });
}

function initDocsListResizer() {
  const handle = document.getElementById("docsListResizer");
  const docsList = document.getElementById("docsList");
  const root = document.documentElement;
  if (!handle || !docsList) return;
  const savedHeight = Number(localStorage.getItem("localRagDocsListHeight"));
  if (savedHeight >= 140 && savedHeight <= 700) {
    root.style.setProperty("--docs-list-h", `${savedHeight}px`);
  }
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = docsList.getBoundingClientRect().height;
    handle.classList.add("dragging");
    const move = (moveEvent) => {
      const maximum = Math.min(700, Math.round(window.innerHeight * 0.7));
      const height = Math.max(140, Math.min(maximum, startHeight + moveEvent.clientY - startY));
      root.style.setProperty("--docs-list-h", `${height}px`);
      localStorage.setItem("localRagDocsListHeight", String(height));
    };
    const stop = () => {
      handle.classList.remove("dragging");
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", stop);
      document.removeEventListener("pointercancel", stop);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", stop);
    document.addEventListener("pointercancel", stop);
  });
}

initPanelResizers();
initDocsListResizer();
fetchStatus();

// ── Resizable inspector panel ────────────────────────────
(function setupPanelResize() {
  const handle = document.getElementById("inspectorResizeHandle");
  const workBody = document.getElementById("workspaceBody");
  if (!handle || !workBody) return;

  let dragging = false, startX = 0, startW = 0;

  function beginDrag(clientX) {
    const inspector = document.getElementById("inspectorPanel");
    if (!inspector) return;
    dragging = true;
    startX = clientX;
    startW = inspector.getBoundingClientRect().width;
    handle.classList.add("dragging");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }

  function moveDrag(clientX) {
    if (!dragging) return;
    const delta = startX - clientX;
    const newW = Math.max(240, Math.min(560, startW + delta));
    workBody.style.gridTemplateColumns = "1fr 5px " + newW + "px";
  }

  function endDrag() {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }

  handle.addEventListener("mousedown", function (e) { beginDrag(e.clientX); e.preventDefault(); });
  document.addEventListener("mousemove", function (e) { moveDrag(e.clientX); });
  document.addEventListener("mouseup", endDrag);

  handle.addEventListener("touchstart", function (e) { beginDrag(e.touches[0].clientX); e.preventDefault(); }, { passive: false });
  document.addEventListener("touchmove", function (e) { if (dragging) { moveDrag(e.touches[0].clientX); e.preventDefault(); } }, { passive: false });
  document.addEventListener("touchend", endDrag);
})();
