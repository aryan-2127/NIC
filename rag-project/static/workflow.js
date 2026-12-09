const WF = {
  currentStep: 0,
  demoMode: false,
  config: null,          // from /api/workflow/config
  docs: [],              // from /api/status
  status: null,
  playing: false,
  playTimer: null,
  speed: 1,
  pipeline: {
    ragOn: true,
    mcpOn: true,
  },
  // per-module state
  chunking: { size: 500, overlap: 100, text: "", chunks: [] },
  embedding: { vectors: [], ids: [], shape: [0, 0] },
  projection: { points: [], loaded: false },
  scatter: { canvas: null, ctx: null, zoom: 1, panX: 0, panY: 0, dragging: false, lastX: 0, lastY: 0, hiddenFiles: new Set() },
  live: { stages: [], startTime: 0 },
  sse: { frames: [], simulating: false },
};

const STEPS = [
  { id: "pipeline",   label: "Pipeline Overview",    icon: "[map]" },
  { id: "loading",    label: "Document Loading",      icon: "[docs]" },
  { id: "chunking",   label: "Chunking Lab",          icon: "[cut]" },
  { id: "embedding",  label: "Embedding",             icon: "[vec]" },
  { id: "matrix",     label: "Embedding Matrix",      icon: "[3D]" },
  { id: "vector",     label: "Vector Space",          icon: "[scatter]" },
  { id: "storage",    label: "ChromaDB Storage",      icon: "[db]" },
  { id: "prompt",     label: "Prompt Assembly",       icon: "[prompt]" },
  { id: "agent",      label: "Agent & MCP Tools",     icon: "[agent]" },
  { id: "toggles",    label: "Toggle Matrix",         icon: "[toggle]" },
  { id: "sse",        label: "SSE Inspector",         icon: "[sse]" },
  { id: "live",       label: "Run Live",              icon: "[run]" },
];

const SAMPLE_TEXT = `Local RAG Studio is a fully local question-answering system.
It uses ChromaDB as a vector store and Ollama for both chat and embedding models.
Documents are loaded from the docs/ directory, split into overlapping chunks,
embedded using nomic-embed-text, and stored persistently on disk.
At query time, the question is embedded and the top-K most similar chunks are
retrieved by L2 distance, then injected into the prompt as context.
The AgentScope ReAct agent runs up to 6 iterations, calling MCP tools as needed.
MCP tools include list_docs, read_doc, calculate, and get_current_datetime (IST).
Streaming responses arrive as SSE frames: delta, done, and error types.`;

const FILE_COLORS = ["#B85042","#641F32","#3D6B4F","#5B7FA6","#A07040","#7B6FAA","#4A8080","#B05080"];

const TOOL_DEFS = [
  { name: "list_docs", sig: "() | list[str]", desc: "Lists all files in the docs/ directory.", endpoint: "/api/workflow/tool", body: { tool: "list_docs", args: {} } },
  { name: "read_doc",  sig: "(filename: str) | str", desc: "Returns full extracted text of a document.", endpoint: "/api/workflow/tool", inputField: { label: "filename", placeholder: "e.g. assignment_guidelines.txt" } },
  { name: "calculate", sig: "(expression: str) | str", desc: "Evaluates arithmetic safely via AST parser.", endpoint: "/api/workflow/tool", inputField: { label: "expression", placeholder: "e.g. (128 * 4) + 64", default: "(128 * 4) + 64" } },
  { name: "get_current_datetime", sig: "() | str (IST)", desc: "Returns current date/time in IST (UTC+5:30).", endpoint: "/api/workflow/tool", body: { tool: "get_current_datetime", args: {} } },
  { name: "search_knowledge_base", sig: "(query: str, top_k: int) | ToolChunk", desc: "Searches ChromaDB and returns top-K excerpts.", endpoint: "/api/workflow/tool", inputField: { label: "query", placeholder: "e.g. chunking parameters", default: "chunking parameters" } },
];

const TIPS = {
  "embedding": "A dense vector of floating-point numbers that encodes semantic meaning. Texts with similar meaning have vectors that are close together.",
  "l2-distance": "L2 (Euclidean) distance - the straight-line distance between two points in embedding space. Smaller = more similar.",
  "upsert": "Insert-or-update: if a record with the same ID already exists, it's overwritten; otherwise it's inserted. Prevents duplicates.",
  "top-k": "The number of closest chunks to return from the vector store for each query.",
  "react": "ReAct (Reason + Act): the agent alternates between thinking about what to do and calling a tool, up to a maximum number of iterations.",
  "sse": "Server-Sent Events: a one-way HTTP stream from server to browser. The server pushes data frames without the browser polling.",
  "chunk-overlap": "Repeating some characters between adjacent chunks so context at boundaries appears complete in at least one chunk.",
  "pca": "Principal Component Analysis: a math technique to project high-dimensional vectors (768 dims) down to 2D for visualization.",
};

// ===========================================================
// 2. Bootstrap
// ===========================================================
function initWorkflow() {
  buildOverlayHTML();
  attachNavListeners();
  attachKeyboardListeners();
  attachTooltips();
  setTimeout(() => {
    setupDragResize();
    addLogToggleBtn();
  }, 150);
}

async function openWorkflow() {
  const overlay = document.getElementById("workflowOverlay");
  overlay.hidden = false;
  document.body.style.overflow = "hidden";

  // Load config + status once
  if (!WF.config) {
    await loadConfig();
  }

  goToStep(WF.currentStep);
}

function closeWorkflow() {
  const overlay = document.getElementById("workflowOverlay");
  overlay.hidden = true;
  document.body.style.overflow = "";
  stopPlay();
}

// ===========================================================
// 3. HTML scaffold
// ===========================================================
function buildOverlayHTML() {
  const overlay = document.createElement("div");
  overlay.id = "workflowOverlay";
  overlay.hidden = true;
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Workflow Explorer");

  // Nav
  const stepItems = STEPS.map((s, i) => `
    <button class="wf-step-btn" data-step="${i}" aria-label="Go to step ${i+1}: ${s.label}">
      <span class="wf-step-num">${i+1}</span>
      <span>${s.icon} ${s.label}</span>
    </button>`).join("");

  overlay.innerHTML = `
    <nav class="wf-nav" aria-label="Workflow steps" id="wfNav">
      <div class="wf-nav-header">
        <div class="wf-nav-title">ð­ Workflow Explorer</div>
        <div class="wf-nav-sub">Step-by-step pipeline walkthrough</div>
        <div class="wf-nav-progress"><div class="wf-nav-progress-bar" id="wfProgressBar" style="width:0%"></div></div>
      </div>
      ${stepItems}
      <div class="wf-nav-close">
        <button class="wf-close-btn" id="wfCloseBtn">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" width="13" height="13"><path d="M2 2l12 12M14 2L2 14" stroke-linecap="round"/></svg>
          Back to Chat
        </button>
      </div>
    </nav>
    <div class="wf-resize-handle" id="wfResizeHandle" title="Drag to resize"></div>

    <div class="wf-main">
      <div class="wf-topbar">
        <div class="wf-topbar-left">
          <div>
            <div class="wf-stage-label" id="wfStageLabel">Stage A</div>
            <div class="wf-stage-title" id="wfStageTitle">Pipeline Overview</div>
          </div>
          <span class="wf-demo-badge" id="wfDemoBadge" style="display:none">â[gear] ï¸ Demo mode</span>
        </div>
        <div class="wf-topbar-controls">
          <button class="wf-ctrl-btn" id="wfPrevBtn" aria-label="Previous step">-> Prev</button>
          <button class="wf-ctrl-btn primary" id="wfPlayBtn" aria-label="Play/pause auto-advance">> Play</button>
          <button class="wf-ctrl-btn" id="wfNextBtn" aria-label="Next step">Next |</button>
          <div class="wf-speed-wrap">
            <span>Speed</span>
            <input type="range" id="wfSpeedSlider" min="0.5" max="3" step="0.5" value="1" aria-label="Playback speed">
            <span id="wfSpeedLabel" class="mono">1Ã-</span>
          </div>
        </div>
      </div>

      <div class="wf-content" id="wfContent">
        ${buildModuleA()}
        ${buildModuleB()}
        ${buildModuleC()}
        ${buildModuleD()}
        ${buildModuleMatrix()}
        ${buildModuleE()}
        ${buildModuleF()}
        ${buildModuleG()}
        ${buildModuleH()}
        ${buildModuleI()}
        ${buildModuleJ()}
        ${buildModuleK()}
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
}

// ===========================================================
// 4. Module HTML builders
// ===========================================================
function moduleShell(id, label, title, whatHtml, mainHtml, hoodHtml) {
  return `
<section class="wf-module" id="wfMod-${id}" role="tabpanel" aria-label="${title}">
  <div class="wf-what-box">${whatHtml}</div>
  ${mainHtml}
  <details class="wf-hood">
    <summary class="wf-hood-toggle">
      ð§ Under the hood
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 4l4 4 4-4" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </summary>
    <div class="wf-hood-body">${hoodHtml}</div>
  </details>
  <div class="wf-module-footer">
    <button class="wf-prev-btn" onclick="window._wfPrev()">-> Previous</button>
    <button class="wf-next-btn" onclick="window._wfNext()">Next |</button>
  </div>
</section>`;
}

function buildModuleA() {
  return moduleShell("pipeline", "A", "Pipeline Overview",
    `The <strong>complete pipeline</strong> in one diagram. Click any node to jump to that module. Toggle RAG/MCP to see which paths activate.`,
    `<div class="wf-card">
      <div class="wf-card-title">Live Pipeline Controls</div>
      <div class="wf-pipeline-controls">
        <label class="toggle-chip" title="Toggle RAG path">
          <input type="checkbox" id="wfRagToggle" checked>
          <span class="toggle-track"></span> RAG path
        </label>
        <label class="toggle-chip" title="Toggle MCP path">
          <input type="checkbox" id="wfMcpToggle" checked>
          <span class="toggle-track"></span> MCP path
        </label>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-pipeline-wrap">
        <svg id="wfPipelineSvg" class="wf-pipeline-svg" viewBox="0 0 1100 420" xmlns="http://www.w3.org/2000/svg">
          ${buildPipelineSVGContent()}
        </svg>
      </div>
    </div>
    <div class="wf-card" id="wfNodeDetail" style="display:none">
      <div class="wf-card-title" id="wfNodeDetailTitle">Node Details</div>
      <div id="wfNodeDetailBody" style="font-size:13px;color:var(--text-secondary);line-height:1.6"></div>
    </div>`,
    `The master diagram maps to: <code>web_app.py</code> (HTTP layer), <code>pipeline.py</code> (RAG indexing + retrieval), <code>loader.py</code> (document extraction), <code>server.py</code> (MCP tools), <code>_agent.py</code> (AgentScope ReAct loop).`
  );
}

function buildPipelineSVGContent() {
  // Returns raw SVG content for the pipeline diagram
  const nodes = [
    // Indexing phase
    { id:"docs",     x:30,  y:30,  w:130, h:60, label:"docs/",          sub:"PDF.MD.TXT.IMG",  color:"#B85042", step:1 },
    { id:"loader",   x:200, y:30,  w:150, h:60, label:"loader.py",       sub:"load_documents",  color:"#843D50", step:1 },
    { id:"chunker",  x:390, y:30,  w:150, h:60, label:"pipeline.py",     sub:"chunk_documents", color:"#641F32", step:2 },
    { id:"embedder", x:580, y:30,  w:160, h:60, label:"OllamaEmbedder",  sub:"embed_texts Ã-16", color:"#4A6080", step:3 },
    { id:"chroma",   x:780, y:30,  w:150, h:60, label:"ChromaDB",        sub:"upsert_chunks",   color:"#3D6B4F", step:6 },
    // Query phase
    { id:"browser",  x:30,  y:230, w:130, h:60, label:"Browser",         sub:"POST /api/chat/stream", color:"#5B7FA6", step:7 },
    { id:"webapp",   x:200, y:230, w:150, h:60, label:"web_app.py",      sub:"embed+retrieve",  color:"#4A6080", step:7 },
    { id:"agent",    x:390, y:230, w:150, h:60, label:"AgentScope",      sub:"ReAct max_iters=6",color:"#641F32", step:8 },
    { id:"ollama",   x:580, y:230, w:160, h:60, label:"Ollama",          sub:"qwen2.5:3b stream", color:"#843D50", step:0 },
    { id:"mcp",      x:390, y:340, w:150, h:60, label:"MCP Server",      sub:"stdio 4 tools",   color:"#3D6B4F", step:8 },
    { id:"sse",      x:780, y:230, w:150, h:60, label:"SSE Stream",      sub:"delta.done.error", color:"#A07040", step:10 },
  ];

  const edges = [
    // Indexing
    { from:"docs", to:"loader", rag:true },
    { from:"loader", to:"chunker", rag:true },
    { from:"chunker", to:"embedder", rag:true },
    { from:"embedder", to:"chroma", rag:true },
    // Query
    { from:"browser", to:"webapp" },
    { from:"webapp", to:"chroma", rag:true, label:"top-K" },
    { from:"webapp", to:"agent" },
    { from:"agent", to:"ollama" },
    { from:"agent", to:"mcp", mcp:true },
    { from:"mcp", to:"agent", mcp:true },
    { from:"ollama", to:"sse" },
    { from:"sse", to:"browser" },
  ];

  const nodeLookup = {};
  nodes.forEach(n => nodeLookup[n.id] = n);

  let edgeSvg = edges.map(e => {
    const a = nodeLookup[e.from];
    const b = nodeLookup[e.to];
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x;
    const y2 = b.y + b.h / 2;
    const mx = (x1 + x2) / 2;
    const cls = e.rag ? "wf-edge rag-edge" : e.mcp ? "wf-edge mcp-edge" : "wf-edge";
    const stroke = e.rag ? "#3D6B4F" : e.mcp ? "#641F32" : "#BEB9AE";
    const lbl = e.label ? `<text x="${mx}" y="${Math.min(y1,y2)-5}" text-anchor="middle" font-size="9" fill="${stroke}" font-family="JetBrains Mono,monospace">${e.label}</text>` : "";
    return `<path class="${cls}" d="M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="1.8" marker-end="url(#arrowHead)" opacity="0.7"/>
    ${lbl}`;
  }).join("\n");

  let nodeSvg = nodes.map(n => {
    return `<g class="wf-node" data-node="${n.id}" data-step="${n.step}" transform="translate(${n.x},${n.y})" tabindex="0" role="button" aria-label="Node: ${n.label}">
      <rect class="node-bg" x="0" y="0" width="${n.w}" height="${n.h}" rx="10" fill="white" stroke="${n.color}" stroke-width="1.5" filter="url(#nodeShadow)"/>
      <circle cx="20" cy="20" r="8" fill="${n.color}" opacity="0.15"/>
      <circle cx="20" cy="20" r="4" fill="${n.color}"/>
      <text x="34" y="22" font-size="12" font-weight="600" fill="#2A2520" font-family="Inter,sans-serif">${n.label}</text>
      <text x="12" y="46" font-size="9.5" fill="#6E6560" font-family="JetBrains Mono,monospace">${n.sub}</text>
    </g>`;
  }).join("\n");

  // Phase labels
  const phaseLabels = `
    <text x="470" y="15" text-anchor="middle" font-size="11" font-weight="700" fill="#3D6B4F" font-family="Inter,sans-serif" letter-spacing="0.08em" opacity="0.8"> " INDEXING PHASE  "</text>
    <text x="470" y="215" text-anchor="middle" font-size="11" font-weight="700" fill="#641F32" font-family="Inter,sans-serif" letter-spacing="0.08em" opacity="0.8"> " QUERY PHASE  "</text>
    <line x1="10" y1="195" x2="950" y2="195" stroke="#D6D1C8" stroke-width="1" stroke-dasharray="6,4"/>
  `;

  return `
    <defs>
      <marker id="arrowHead" markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto">
        <path d="M0 0 L8 3 L0 6 Z" fill="#BEB9AE"/>
      </marker>
      <filter id="nodeShadow" x="-10%" y="-10%" width="120%" height="140%">
        <feDropShadow dx="0" dy="1" stdDeviation="2" flood-color="rgba(48,37,31,0.08)"/>
      </filter>
    </defs>
    ${phaseLabels}
    ${edgeSvg}
    ${nodeSvg}
  `;
}

function buildModuleB() {
  return moduleShell("loading", "B", "Document Loading",
    `When <strong>load_documents()</strong> runs, it scans the <code>docs/</code> folder and routes each file through the right extractor: UTF-8 for text/markdown, pymupdf for PDFs, pytesseract OCR for images.`,
    `<div class="wf-card">
      <div class="wf-card-title">Files in docs/</div>
      <div class="wf-file-grid" id="wfFileGrid"><div style="color:var(--text-muted);font-size:12px">Loading-¦</div></div>
    </div>
    <div class="wf-card" id="wfExtractCard" style="display:none">
      <div class="wf-card-title">Extraction route</div>
      <div class="wf-extraction-route" id="wfExtractionRoute"></div>
      <div class="wf-text-preview" id="wfTextPreview">Select a file above to preview its extracted text.</div>
    </div>`,
    `<code>local_assistant/rag/loader.py</code> -º <code>read_document_text()</code><br>
    PDF: <code>pymupdf</code> (primary) | <code>pypdf</code> (fallback); embedded images OCR'd via <code>pytesseract</code> if installed.<br>
    Images: <code>pytesseract.image_to_string()</code>; placeholder note if Tesseract is missing.<br>
    TXT/MD: plain UTF-8 read.`
  );
}

function buildModuleC() {
  return moduleShell("chunking", "C", "Chunking Lab",
    `<strong>chunk_documents()</strong> splits each document into overlapping character windows. Adjust the sliders to see the effect live. The stats here run on a <em>sample text</em> in-browser - click <strong>Apply to backend</strong> to re-index your real docs with the new parameters.`,
    `<div class="wf-card">
      <div class="wf-card-title">Parameters</div>
      <div class="wf-chunk-controls">
        <div class="wf-slider-group">
          <div class="wf-slider-label">Chunk size <span class="wf-slider-val" id="wfChunkSizeVal">500</span></div>
          <input type="range" id="wfChunkSizeSlider" min="100" max="2000" step="50" value="500" aria-label="Chunk size">
        </div>
        <div class="wf-slider-group">
          <div class="wf-slider-label">Overlap <span class="wf-slider-val" id="wfOverlapVal">100</span></div>
          <input type="range" id="wfOverlapSlider" min="0" max="500" step="10" value="100" aria-label="Overlap">
        </div>
        <button class="wf-ctrl-btn" id="wfResetChunkBtn" title="Reset to .env defaults">->º Reset to .env</button>
      </div>
      <div style="margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <button class="wf-ctrl-btn primary" id="wfApplyChunkBtn">â[!] Apply to backend &amp; re-index</button>
        <span id="wfApplyChunkStatus" style="font-size:12px;color:var(--text-muted)">Note: This will re-embed all docs with the new parameters. .env is not changed.</span>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Stats <span style="font-size:10px;font-weight:400;color:var(--text-muted)">(computed on sample text below - real doc chunk counts may differ)</span></div>
      <div class="wf-chunk-stats">
        <div class="wf-stat-pill"><span class="wf-stat-num" id="wfTotalChunks"> "</span><span class="wf-stat-label">Chunks</span></div>
        <div class="wf-stat-pill"><span class="wf-stat-num" id="wfAvgLen"> "</span><span class="wf-stat-label">Avg length</span></div>
        <div class="wf-stat-pill"><span class="wf-stat-num" id="wfOverlapPct"> "</span><span class="wf-stat-label">Overlap %</span></div>
        <div class="wf-stat-pill"><span class="wf-stat-num" id="wfEmbedBatches"> "</span><span class="wf-stat-label">Embed batches</span></div>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title" style="display:flex;justify-content:space-between;align-items:center">
        Visual chunks
        <select id="wfChunkSourceSel" style="padding:4px 8px;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);background:var(--bg-elevated);font-size:11px;color:var(--text-primary);outline:none">
          <option value="_sample">Sample text</option>
        </select>
      </div>
      <div class="wf-chunk-vis" id="wfChunkVis"><span style="color:var(--text-muted)">Computing-¦</span></div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Chunk list</div>
      <div class="wf-chunk-list" id="wfChunkList"></div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title" data-wf-tip="chunk-overlap">Why overlap? <span style="font-size:10px;color:var(--text-muted)">(click to toggle)</span></div>
      <div id="wfOverlapDemo" style="display:none;font-size:12.5px;line-height:1.65;color:var(--text-secondary)">
        <p>Imagine a sentence that spans the boundary between two chunks:</p>
        <p><strong>Without overlap:</strong><br>
        Chunk 0: "-¦The RAG pipeline uses ChromaDB for vector"<br>
        Chunk 1: "storage and retrieval based on L2 distance-¦"<br>
        | Neither chunk contains the full sentence.</p>
        <p><strong>With 100-char overlap:</strong><br>
        Chunk 0: "-¦The RAG pipeline uses ChromaDB for vector storage and retrieval based on L2 distance-¦"<br>
        | The boundary context appears complete in at least one chunk.</p>
      </div>
    </div>`,
    `<code>local_assistant/rag/pipeline.py</code> -º <code>chunk_text()</code> | <code>chunk_documents()</code><br>
    Algorithm: character windows, <code>step = chunk_size â- overlap</code>; split points prefer <code>\\n</code> then <code>' '</code> over the second half of each window to avoid mid-word cuts.<br>
    Chunk IDs: <code>"{source}::chunk_{index}"</code> - used as ChromaDB upsert keys.`
  );
}

function buildModuleD() {
  return moduleShell("embedding", "D", "Embedding",
    `<strong>OllamaEmbedder.embed_texts()</strong> sends chunk text to <span data-wf-tip="embedding">nomic-embed-text</span> and receives a dense float vector per chunk (e.g. 768 dimensions). The selector below shows <strong>real chunks stored in your ChromaDB</strong>. You can also type custom text to see how its embedding looks.`,
    `<div class="wf-card">
      <div class="wf-card-title">Pick a chunk from your indexed docs</div>
      <select id="wfEmbedChunkSel" style="padding:7px 10px;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);background:var(--bg-elevated);font-family:var(--font-sans);font-size:12px;color:var(--text-primary);width:100%;outline:none">
        <option value="0">Loading-¦</option>
      </select>
      <div style="margin-top:10px">
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:4px">Or type custom text to embed:</div>
        <div style="display:flex;gap:8px">
          <input id="wfEmbedCustomInput" type="text" placeholder="Type any text-¦" style="flex:1;padding:7px 10px;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);background:var(--bg-surface);font-family:var(--font-sans);font-size:12px;color:var(--text-primary);outline:none">
          <button class="wf-ctrl-btn primary" id="wfEmbedCustomBtn">Embed ></button>
        </div>
        <div id="wfEmbedCustomNote" style="font-size:11px;color:var(--text-muted);margin-top:4px"></div>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Embedding pipeline</div>
      <div class="wf-embed-flow" id="wfEmbedFlow">
        <div class="wf-embed-box"><div class="wf-embed-box-label">Text</div><div class="wf-embed-box-val" id="wfEmbedTextSnip"> "</div></div>
        <div class="wf-embed-arrow">|</div>
        <div class="wf-embed-box"><div class="wf-embed-box-label">Model</div><div class="wf-embed-box-val">nomic-embed-text</div></div>
        <div class="wf-embed-arrow">|</div>
        <div class="wf-embed-box"><div class="wf-embed-box-label">Vector shape</div><div class="wf-embed-box-val" id="wfEmbedShape">? dims</div></div>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Vector bar chart (first 128 dims)</div>
      <canvas id="wfVectorCanvas" width="800" height="80" style="width:100%;border-radius:var(--radius-sm)"></canvas>
      <div id="wfVectorTip" style="font-size:11px;font-family:var(--font-mono);color:var(--text-muted);margin-top:4px">Hover to inspect dimension values.</div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Heatmap strip (first 256 dims)</div>
      <canvas id="wfHeatmapCanvas" width="800" height="30" style="width:100%;border-radius:var(--radius-sm);cursor:crosshair"></canvas>
      <div id="wfHeatmapTip" style="font-size:11px;font-family:var(--font-mono);color:var(--text-muted);margin-top:4px">Hover to see value. Red=positive, Blue=negative.</div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Batching</div>
      <p style="font-size:12.5px;color:var(--text-secondary);margin:0;line-height:1.6">
        Chunks are sent to Ollama in batches of <strong>16</strong> to avoid memory spikes.<br>
        Total embed calls = <strong id="wfBatchCalc"> "</strong> batches for the current document set.
      </p>
    </div>`,
    `<code>pipeline.py</code> -º <code>OllamaEmbedder.embed_texts()</code><br>
    Uses <code>ollama.Client.embed(model=..., input=batch)</code>; iterates in slices of 16.<br>
    Vector dimensionality depends on the model: nomic-embed-text | 768 dims.`
  );
}

function buildModuleMatrix() {
  return moduleShell("matrix", "E", "Embedding Matrix",
    `Interactive 3D visualization - <strong>X axis = chunk index</strong>, <strong>Y axis = embedding value</strong>, <strong>Z axis = dimension</strong>. Drag to rotate freely. The 2D heatmap tab shows the full grid.`,
    `<div class="wf-card">
      <div class="wf-card-title" style="display:flex;justify-content:space-between;align-items:center">
        <span>Matrix <span class="mono" id="wfMatrixShape" style="color:var(--text-muted);font-size:11px">loading-¦</span></span>
        <div class="wf-view-toggle">
          <button class="wf-view-btn" id="wfMatrix2dBtn">2D Heatmap</button>
          <button class="wf-view-btn active" id="wfMatrix3dBtn">3D Rotate</button>
        </div>
      </div>
      <div id="wfMatrix3dPane" style="position:relative;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);background:#1a1612;overflow:hidden">
        <canvas id="wfMatrix3dCanvas" style="display:block;width:100%;cursor:grab" height="420"></canvas>
        <div style="position:absolute;bottom:8px;left:12px;font-size:11px;color:rgba(255,255,255,0.4);font-family:var(--font-mono)">drag to rotate . scroll to zoom</div>
        <div id="wfMatrix3dTip" style="position:absolute;display:none;padding:5px 9px;background:rgba(26,22,18,0.9);border:1px solid rgba(255,255,255,0.15);border-radius:6px;font-size:11px;font-family:var(--font-mono);color:#f0ebe4;pointer-events:none"></div>
      </div>
      <div id="wfMatrix2dPane" style="display:none;position:relative;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);overflow:hidden">
        <canvas id="wfMatrixCanvas" height="300" style="width:100%;display:block;cursor:crosshair"></canvas>
        <div class="wf-canvas-tooltip" id="wfMatrixTooltip" style="display:none;position:fixed"></div>
      </div>
      <p style="font-size:11px;color:var(--text-muted);margin:8px 0 0">
        3D view shows first <strong id="wfMatrix3dInfo"> "</strong> chunks Ã- <strong id="wfMatrix3dDims"> "</strong> dims for performance.
        Colors: <span style="color:#e05050">â- </span> positive &nbsp; <span style="color:#5080e0">â- </span> negative.
      </p>
    </div>
    <div class="wf-card" id="wfMatrixChunkCard" style="display:none">
      <div class="wf-card-title">Selected chunk</div>
      <div class="wf-text-preview" id="wfMatrixChunkText"></div>
    </div>`,
    `<code>pipeline.py</code> -º <code>LocalVectorStore._collection.get()</code> returns stored embeddings.<br>
    3D view: software-rendered bar chart using canvas 2D API with rotation matrix math. Full matrix shape e.g. <strong>4775 Ã- 768</strong>, sampled to <=¤40 chunks Ã- <=¤64 dims for the 3D view.`
  );
}

function buildModuleF() {
  return moduleShell("storage", "F", "ChromaDB Storage",
    `ChromaDB stores each chunk as a record with an <strong>ID</strong>, document text, embedding vector, and metadata. The <span data-wf-tip="upsert">upsert</span> operation prevents duplicates. Select a document below to see its real record from ChromaDB.`,
    `<div class="wf-card">
      <div class="wf-card-title">Browse live records</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <select id="wfStorageDocSel" style="flex:1;min-width:200px;padding:7px 10px;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);background:var(--bg-elevated);font-family:var(--font-sans);font-size:12px;color:var(--text-primary);outline:none">
          <option value=""> " any document  "</option>
        </select>
        <button class="wf-ctrl-btn primary" id="wfStorageLoadBtn">Load record ></button>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Record anatomy</div>
      <div class="wf-record-anatomy" id="wfRecordAnatomy">
        <div class="wf-record-row"><span class="wf-record-key">id</span><span class="wf-record-val" id="wfRecId"> "</span></div>
        <div class="wf-record-row"><span class="wf-record-key">document</span><span class="wf-record-val" id="wfRecDoc"> "</span></div>
        <div class="wf-record-row"><span class="wf-record-key">embedding</span><span class="wf-record-val" id="wfRecEmbed"> "</span></div>
        <div class="wf-record-row"><span class="wf-record-key">metadata.source</span><span class="wf-record-val" id="wfRecSource"> "</span></div>
        <div class="wf-record-row"><span class="wf-record-key">metadata.chunk_index</span><span class="wf-record-val" id="wfRecChunkIdx"> "</span></div>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Upsert demo - no duplicates</div>
      <div class="wf-upsert-demo">
        <div class="wf-upsert-box">
          <div class="wf-upsert-title insert">NEW ID | INSERT</div>
          <p style="font-size:12px;color:var(--text-secondary);margin:0;line-height:1.5">First time a chunk is indexed, ChromaDB adds a new row. Total count increases by 1.</p>
        </div>
        <div class="wf-upsert-box">
          <div class="wf-upsert-title overwrite">SAME ID | OVERWRITE</div>
          <p style="font-size:12px;color:var(--text-secondary);margin:0;line-height:1.5">If the same file is re-indexed, existing chunk IDs are updated in place. Count stays the same.</p>
        </div>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Collection stats</div>
      <div style="display:flex;gap:12px;flex-wrap:wrap">
        <div class="wf-stat-pill"><span class="wf-stat-num" id="wfChromaCount"> "</span><span class="wf-stat-label">Total chunks</span></div>
        <div class="wf-stat-pill"><span class="wf-stat-num" id="wfChromaDocs"> "</span><span class="wf-stat-label">Documents</span></div>
        <div class="wf-stat-pill" style="min-width:160px"><span class="wf-stat-num" style="font-size:12px" id="wfChromaPath"> "</span><span class="wf-stat-label">Persist path</span></div>
      </div>
    </div>`,
    `<code>pipeline.py</code> -º <code>LocalVectorStore.upsert_chunks()</code> calls <code>chromadb.PersistentClient.collection.upsert(ids=-¦)</code>.<br>
    Persistence: ChromaDB writes to <code>.chroma_db/</code> on every upsert - no flush needed. Survives server restarts.`
  );
}

function buildModuleG() {
  return moduleShell("prompt", "G", "Prompt Assembly",
    `Before the agent runs, retrieved chunks are formatted into a <strong>context block</strong> and prepended to the user question. The prompt assembles automatically as you type.`,
    `<div class="wf-card">
      <div class="wf-card-title">Ask a question</div>
      <div class="wf-prompt-query-wrap">
        <input id="wfPromptQueryInput" class="wf-prompt-query-input" type="text" placeholder="Type a question - prompt assembles live-¦" value="What are the chunking parameters?">
        <button class="wf-ctrl-btn primary" id="wfPromptAssembleBtn">Assemble ></button>
      </div>
      <div style="margin-top:8px;display:flex;align-items:center;gap:10px">
        <label class="toggle-chip" title="Toggle RAG context injection">
          <input type="checkbox" id="wfPromptRagToggle" checked>
          <span class="toggle-track"></span> Include RAG context
        </label>
        <span class="wf-token-counter" id="wfPromptCounter">0 chars</span>
        <span id="wfPromptSpinner" style="display:none;font-size:11px;color:var(--text-muted)">â³ Retrieving-¦</span>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Assembled prompt <span style="font-size:10px;font-weight:400;color:var(--accent-green)">â-  context</span> <span style="font-size:10px;font-weight:400;color:var(--accent-burgundy)">â-  question</span> <span style="font-size:10px;font-weight:400;color:var(--text-muted)">â-  instruction</span></div>
      <div class="wf-prompt-box" id="wfPromptBox">Start typing above-¦</div>
    </div>
    <div class="wf-card" id="wfPromptChunksCard" style="display:none">
      <div class="wf-card-title">Retrieved chunks</div>
      <div id="wfPromptChunks" class="wf-chunk-list"></div>
    </div>`,
    `<code>web_app.py</code> -º <code>api_chat_stream()</code> builds <code>prompt_text</code>:<br>
    <code>format_context(retrieved_chunks)</code> | numbered list with source filenames | prepended as "Retrieved Local Document Context:" block.`
  );
}

function buildModuleH() {
  return moduleShell("agent", "H", "Agent & MCP Tools",
    `The <span data-wf-tip="react">ReAct agent</span> alternates between <strong>Thought | Action (tool call) | Observation</strong>, up to 6 iterations, before writing the final answer.`,
    `<div class="wf-card">
      <div class="wf-card-title">ReAct loop animation</div>
      <div class="wf-react-loop" id="wfReactLoop">
        ${["Thought","Action","Observation","Thought","Action","Final Answer"].map((s,i)=>`
        <div class="wf-react-step" id="wfReactStep${i}">
          <div class="wf-react-icon">${["ð§ ","â[gear]¡","ð","ð§ ","â[gear]¡","âx"][i]}</div>
          <div>
            <div class="wf-react-label">${s}</div>
            <div class="wf-react-content" id="wfReactContent${i}">${getReactStepDefault(i)}</div>
          </div>
        </div>`).join("")}
      </div>
      <div style="margin-top:12px;display:flex;gap:8px">
        <button class="wf-ctrl-btn primary" id="wfAnimateReactBtn">> Animate loop</button>
        <button class="wf-ctrl-btn" id="wfResetReactBtn">->º Reset</button>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">MCP Tools - click "Try it"</div>
      <div class="wf-tool-grid" id="wfToolGrid"></div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Security boundaries</div>
      <div class="wf-security-box">
        <div class="wf-security-icon">ð¡ï¸</div>
        <div class="wf-security-text">
          <strong>read_doc / list_docs</strong>: sandboxed to <code>docs/</code>. Path traversal (e.g. <code>../../.env</code>) is rejected with <code>PermissionError</code> before file open.<br>
          <strong>calculate</strong>: Python AST parser - only <code>+  â-  *  /  **</code> on literal numbers. <code>eval()</code> never called.
        </div>
      </div>
    </div>`,
    `<code>agentscope/agent/_agent.py</code> -º <code>Agent.reply_stream()</code><br>
    MCP tools registered via <code>MCPSessionManager</code> (<code>local_assistant/mcp/client.py</code>).<br>
    Stdio transport: <code>StdioMCPConfig</code> | subprocess pipe | <code>server.py</code>.`
  );
}

function getReactStepDefault(i) {
  return ["I need to find the chunking parameters used in this project.",
    "Calling search_knowledge_base(query='chunking parameters')",
    "Retrieved 3 chunks from local_rag_architecture.md mentioning chunk_size=500, overlap=100.",
    "I have the parameters. I should format a clear answer.",
    "No further tool calls needed.",
    "The chunking parameters are: chunk_size=500, chunk_overlap=100 (from local_rag_architecture.md)."][i];
}

function buildModuleI() {
  const cells = [
    { title:"Both ON (default)", rag:true, mcp:true, desc:"Richest capability. RAG pre-fetches top-K chunks into the prompt; agent can also call search_knowledge_base, list_docs, read_doc, calculate, get_current_datetime.", tools:["list_docs","read_doc","calculate","get_current_datetime","search_knowledge_base"] },
    { title:"RAG ON, MCP OFF",   rag:true, mcp:false, desc:"Pre-fetched context in prompt. No full MCP toolset, but get_current_datetime is always available via fallback toolkit.", tools:["get_current_datetime","search_knowledge_base"] },
    { title:"RAG OFF, MCP ON",   rag:false, mcp:true, desc:"No pre-fetch. Agent must actively call search_knowledge_base or read_doc to find information.", tools:["list_docs","read_doc","calculate","get_current_datetime","search_knowledge_base"] },
    { title:"Both OFF",          rag:false, mcp:false, desc:"LLM answers from training knowledge only - no document access of any kind.", tools:["get_current_datetime"] },
  ];
  const grid = cells.map((c,i) => `
    <div class="wf-toggle-cell" data-cell="${i}" role="button" tabindex="0" aria-pressed="false">
      <div class="wf-toggle-cell-title">${c.title}</div>
      <div class="wf-toggle-cell-badges">
        <span class="wf-badge ${c.rag?'on':'off'}">RAG ${c.rag?'ON':'OFF'}</span>
        <span class="wf-badge ${c.mcp?'on':'off'}">MCP ${c.mcp?'ON':'OFF'}</span>
      </div>
      <div class="wf-toggle-cell-desc">${c.desc}</div>
      <div class="wf-toolkit-list">${c.tools.map(t=>`<span class="wf-toolkit-chip">${t}</span>`).join("")}</div>
    </div>`).join("");

  return moduleShell("toggles", "I", "Toggle Matrix",
    `The RAG and MCP toggles change <strong>what toolkit the agent receives</strong> and whether context is pre-fetched. <code>get_current_datetime</code> is always present.`,
    `<div class="wf-card">
      <div class="wf-card-title">Select a combination</div>
      <div class="wf-toggle-grid" id="wfToggleGrid">${grid}</div>
    </div>`,
    `<code>web_app.py</code> -º <code>api_chat_stream()</code>: if <code>use_mcp and runtime.mcp_manager.toolkit</code> | full MCP toolkit; else minimal toolkit with <code>get_current_datetime</code> always injected via <code>FunctionTool</code>.`
  );
}

function buildModuleJ() {
  return moduleShell("sse", "J", "SSE Inspector",
    `Responses arrive as a stream of <span data-wf-tip="sse">Server-Sent Event</span> frames. Each <code>delta</code> frame carries one or more tokens; the final <code>done</code> frame carries metadata.`,
    `<div class="wf-card">
      <div class="wf-card-title">Simulation controls</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="wf-ctrl-btn primary" id="wfSseSimBtn">> Simulate normal response</button>
        <button class="wf-ctrl-btn" id="wfSseToolBtn">ð§ Simulate tool-call turn</button>
        <button class="wf-ctrl-btn" id="wfSseClearBtn">âx Clear</button>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Frame timeline</div>
      <div class="wf-sse-timeline" id="wfSseTimeline"></div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Fallback chain</div>
      <div style="font-size:12.5px;line-height:1.65;color:var(--text-secondary)">
        When the agent calls a tool, there may be no <code>TextBlockDeltaEvent</code> tokens during tool execution. The server handles this with:<br><br>
        <strong>1.</strong> <code>TextBlockDeltaEvent</code> | token-by-token streaming (normal path)<br>
        <strong>2.</strong> <code>TextBlockEndEvent.text</code> | full block text after tool call<br>
        <strong>3.</strong> <code>ReplyEndEvent</code> | <code>AgentState.get_reply_message("Assistant")</code> | last-resort text
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Raw frame log <button class="wf-ctrl-btn" id="wfCopyLogBtn" style="float:right;padding:3px 8px;font-size:11px">Copy</button></div>
      <div class="wf-raw-log" id="wfRawLog"></div>
    </div>`,
    `<code>web_app.py</code> -º <code>event_generator()</code> yields <code>data: {json}\\n\\n</code> SSE frames.<br>
    <code>static/app.js</code> -º <code>sendQuestion()</code> reads via <code>res.body.getReader()</code> and splits on <code>"\\n"</code>.`
  );
}

function buildModuleK() {
  const stages = [
    { id:"embed_q",   icon:"[vec]", label:"Embed question" },
    { id:"retrieve",  icon:"ð", label:"ChromaDB retrieve" },
    { id:"prompt",    icon:"[prompt]", label:"Assemble prompt" },
    { id:"agent",     icon:"[agent]", label:"Agent ReAct loop" },
    { id:"stream",    icon:"[sse]", label:"Stream tokens" },
    { id:"done",      icon:"âx", label:"Done" },
  ];
  const stageHtml = stages.map(s=>`
    <div class="wf-live-stage pending" id="wfLiveStage-${s.id}">
      <div class="wf-live-stage-icon">${s.icon}</div>
      <div class="wf-live-stage-name">${s.label}</div>
      <div class="wf-live-latency" id="wfLiveMs-${s.id}"> "</div>
    </div>`).join("");

  return moduleShell("live", "K", "Run Live",
    `Ask a real question and watch each pipeline stage light up as it executes. Uses <code>/api/chat/stream</code> with the current RAG/MCP toggle state.`,
    `<div class="wf-card">
      <div class="wf-card-title">Question</div>
      <div class="wf-prompt-query-wrap">
        <input id="wfLiveInput" class="wf-prompt-query-input" type="text" placeholder="Ask a question-¦" value="What is the chunking overlap used in this project?">
        <button class="wf-ctrl-btn primary" id="wfLiveRunBtn">> Run</button>
        <button class="wf-ctrl-btn" id="wfLiveStopBtn" disabled>â-  Stop</button>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Stage tracker</div>
      <div class="wf-live-stages">${stageHtml}</div>
    </div>
    <div class="wf-card" id="wfWaterfallCard" style="display:none">
      <div class="wf-card-title">Latency waterfall</div>
      <div class="wf-waterfall" id="wfWaterfall"></div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Response</div>
      <div class="wf-text-preview" id="wfLiveResponse" style="min-height:60px"> "</div>
    </div>`,
    `<code>web_app.py</code> -º <code>POST /api/chat/stream</code>: SSE endpoint.<br>
    Stage timings are estimated client-side by tracking when the first delta arrives vs request start.`
  );
}

// ===========================================================
// 5. Navigation
// ===========================================================
function attachNavListeners() {
  document.getElementById("wfCloseBtn").addEventListener("click", closeWorkflow);

  document.getElementById("wfNextBtn").addEventListener("click", () => goToStep(WF.currentStep + 1));
  document.getElementById("wfPrevBtn").addEventListener("click", () => goToStep(WF.currentStep - 1));

  document.getElementById("wfPlayBtn").addEventListener("click", togglePlay);

  document.getElementById("wfSpeedSlider").addEventListener("input", e => {
    WF.speed = parseFloat(e.target.value);
    document.getElementById("wfSpeedLabel").textContent = WF.speed + "Ã-";
  });

  document.querySelectorAll(".wf-step-btn").forEach(btn => {
    btn.addEventListener("click", () => goToStep(parseInt(btn.dataset.step)));
  });

  // Pipeline node clicks
  setTimeout(() => {
    document.querySelectorAll(".wf-node").forEach(node => {
      node.addEventListener("click", () => {
        const step = parseInt(node.dataset.step);
        const nid = node.dataset.node;
        showNodeDetail(nid);
      });
      node.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === "-") node.click(); });
    });

    // RAG/MCP toggles on pipeline diagram
    const rt = document.getElementById("wfRagToggle");
    const mt = document.getElementById("wfMcpToggle");
    if (rt) rt.addEventListener("change", updatePipelineHighlight);
    if (mt) mt.addEventListener("change", updatePipelineHighlight);

    // Chunking lab
    setupChunkingLab();

    // Embedding module
    setupEmbeddingModule();

    // Prompt assembly
    setupPromptModule();

    // ReAct animation
    setupAgentModule();

    // Toggle matrix
    setupToggleMatrix();

    // SSE inspector
    setupSseModule();

    // Live run
    setupLiveModule();

    // Hood toggle for overlap demo
    document.querySelector('[data-wf-tip="chunk-overlap"]')?.addEventListener("click", () => {
      const d = document.getElementById("wfOverlapDemo");
      if (d) d.style.display = d.style.display === "none" ? "block" : "none";
    });

  }, 100);

  // prev/next from footer buttons
  window._wfNext = () => goToStep(WF.currentStep + 1);
  window._wfPrev = () => goToStep(WF.currentStep - 1);
}

function attachKeyboardListeners() {
  document.addEventListener("keydown", e => {
    if (document.getElementById("workflowOverlay").hidden) return;
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    if (e.key === "ArrowRight") goToStep(WF.currentStep + 1);
    if (e.key === "ArrowLeft")  goToStep(WF.currentStep - 1);
    if (e.key === "-")          { e.preventDefault(); togglePlay(); }
    if (e.key === "Escape")     closeWorkflow();
  });
}

function goToStep(idx) {
  idx = Math.max(0, Math.min(STEPS.length - 1, idx));
  WF.currentStep = idx;

  // Update nav
  document.querySelectorAll(".wf-step-btn").forEach((btn, i) => {
    btn.classList.toggle("active", i === idx);
    if (i < idx) btn.classList.add("done"); else btn.classList.remove("done");
  });

  // Progress bar
  const pct = idx / (STEPS.length - 1) * 100;
  document.getElementById("wfProgressBar").style.width = pct + "%";

  // Show module
  document.querySelectorAll(".wf-module").forEach((m, i) => {
    m.classList.toggle("active", i === idx);
  });

  // Update topbar
  const labels = ["A","B","C","D","E","F","G","H","I","J","K","K"];
  document.getElementById("wfStageLabel").textContent = `Stage ${labels[idx]}`;
  document.getElementById("wfStageTitle").textContent = STEPS[idx].label;

  // Activate module
  activateModule(STEPS[idx].id);
}

function togglePlay() {
  WF.playing = !WF.playing;
  const btn = document.getElementById("wfPlayBtn");
  if (WF.playing) {
    btn.textContent = "â¸ Pause";
    scheduleNextStep();
  } else {
    btn.textContent = "> Play";
    clearTimeout(WF.playTimer);
  }
}

function stopPlay() {
  WF.playing = false;
  clearTimeout(WF.playTimer);
  const btn = document.getElementById("wfPlayBtn");
  if (btn) btn.textContent = "> Play";
}

function scheduleNextStep() {
  if (!WF.playing) return;
  WF.playTimer = setTimeout(() => {
    if (WF.currentStep < STEPS.length - 1) {
      goToStep(WF.currentStep + 1);
      scheduleNextStep();
    } else {
      stopPlay();
    }
  }, 4000 / WF.speed);
}

// ===========================================================
// 6. Data loading
// ===========================================================
async function loadConfig() {
  try {
    const r = await fetch("/api/workflow/config");
    if (!r.ok) throw new Error("not ok");
    WF.config = await r.json();
    WF.demoMode = false;
    // Demo badge permanently hidden - no need to show it
    wfLog("info", `Config loaded: chunk_size=${WF.config.chunk_size}, overlap=${WF.config.overlap}, chunks=${WF.config.chunks_count}`);
  } catch {
    WF.demoMode = true;
    // Still hidden - don't show demo badge, just use fallback values silently
    wfLog("warn", "Config fetch failed - using fallback defaults");
    WF.config = {
      chunk_size: 500, overlap: 100, top_k: 3,
      chat_model: "qwen2.5:3b", embed_model: "nomic-embed-text",
      docs_dir: "docs", persist_dir: ".chroma_db",
      tools: ["list_docs","read_doc","calculate","get_current_datetime","search_knowledge_base"],
      chunks_count: 0, docs_count: 0,
    };
  }
  // Also fetch status for docs list
  try {
    const r2 = await fetch("/api/status");
    if (r2.ok) { const d = await r2.json(); WF.status = d; WF.docs = d.docs || []; }
  } catch { WF.docs = []; }
}

async function loadEmbeddings() {
  if (WF.embedding.vectors.length > 0) return;
  try {
    const r = await fetch("/api/workflow/embeddings?limit=200");
    if (!r.ok) throw new Error();
    const d = await r.json();
    WF.embedding = d; // { vectors, ids, metadata, shape }
  } catch {
    // Generate mock embeddings for demo
    WF.demoMode = true;
    const n = 50, dims = 32;
    WF.embedding = {
      vectors: Array.from({length:n}, () => Array.from({length:dims}, () => (Math.random()*2-1))),
      ids: Array.from({length:n}, (_,i) => `sample::chunk_${i}`),
      metadata: Array.from({length:n}, (_,i) => ({ source: `sample_doc_${i%3}.txt`, chunk_index:i })),
      shape: [n, dims],
    };
  }
}

async function loadProjection() {
  if (WF.projection.loaded) return;
  try {
    const r = await fetch("/api/workflow/projection?limit=500");
    if (!r.ok) throw new Error();
    const d = await r.json();
    if (d.points && d.points.length > 0) {
      WF.projection = { ...d, loaded: true };
    } else {
      throw new Error("empty");
    }
  } catch {
    // Generate demo scatter from stored embeddings (reduce to 2D with simple variance trick)
    if (WF.embedding.vectors && WF.embedding.vectors.length > 0) {
      const vecs = WF.embedding.vectors;
      const metas = WF.embedding.metadata || [];
      const points = vecs.map((v, i) => ({
        x: v[0] * 10 + v[2] * 5,
        y: v[1] * 10 + v[3] * 5,
        source: metas[i]?.source || `doc_${i % 3}`,
        chunk_index: metas[i]?.chunk_index || i,
      }));
      WF.projection = { points, loaded: true };
      wfLog("info", `Vector space: using client-side demo projection (${points.length} points)`);
    } else {
      WF.projection = { points: generateDemoPoints(), loaded: true };
      wfLog("warn", "Vector space: no embeddings available, using synthetic demo");
    }
  }
}

function generateDemoPoints() {
  // Three synthetic clusters for demo
  const clusters = [
    { cx: 0.2, cy: 0.3, label: "doc1.pdf" },
    { cx: 0.7, cy: 0.6, label: "doc2.pdf" },
    { cx: 0.4, cy: 0.8, label: "doc3.txt" },
  ];
  const points = [];
  clusters.forEach(cl => {
    for (let i = 0; i < 20; i++) {
      points.push({
        x: cl.cx + (Math.random() - 0.5) * 0.15,
        y: cl.cy + (Math.random() - 0.5) * 0.15,
        source: cl.label, chunk_index: i,
      });
    }
  });
  return points;
}

// ===========================================================
// 7. Module activators
// ===========================================================
async function activateModule(id) {
  if (id === "pipeline")  activatePipeline();
  if (id === "loading")   await activateLoading();
  if (id === "chunking")  activateChunking();
  if (id === "embedding") await activateEmbedding();
  if (id === "matrix")    await activateMatrix();
  if (id === "vector")    await activateVectorSpace();
  if (id === "storage")   activateStorage();
  if (id === "prompt")    activatePrompt();
  if (id === "agent")     ; // already set up
  if (id === "toggles")   ; // already set up
  if (id === "sse")       ; // already set up
  if (id === "live")      ; // already set up
}

// â-â- A â-â-
function activatePipeline() {
  updatePipelineHighlight();
}

function updatePipelineHighlight() {
  const ragOn = document.getElementById("wfRagToggle")?.checked ?? true;
  const mcpOn = document.getElementById("wfMcpToggle")?.checked ?? true;
  document.querySelectorAll(".rag-edge").forEach(e => e.style.opacity = ragOn ? "0.85" : "0.15");
  document.querySelectorAll(".mcp-edge").forEach(e => e.style.opacity = mcpOn ? "0.85" : "0.15");
}

const NODE_DETAILS = {
  docs:     { title:"docs/ directory", body:"Source documents. Supported types: .pdf, .md, .txt, .png, .jpg, .jpeg, .webp. Scanned into <code>load_documents()</code> on each index run." },
  loader:   { title:"loader.py - load_documents()", body:"Routes each file: UTF-8 for text/md; pymupdf+pypdf for PDFs; pytesseract OCR for images. Returns a list of <code>Document(source, content)</code>." },
  chunker:  { title:"pipeline.py - chunk_documents()", body:"Splits each document into overlapping character windows. <code>step = chunk_size â- overlap</code>. Split points prefer newlines and spaces." },
  embedder: { title:"OllamaEmbedder.embed_texts()", body:"Calls <code>ollama.Client.embed(model='nomic-embed-text', input=batch)</code> in batches of 16. Returns 768-dim float vectors." },
  chroma:   { title:"ChromaDB - upsert_chunks()", body:"Persistent vector store in <code>.chroma_db/</code>. Uses upsert by chunk_id - re-indexing never creates duplicates." },
  browser:  { title:"Browser - POST /api/chat/stream", body:"Sends JSON payload: <code>{question, use_rag, use_mcp, top_k}</code>. Reads the SSE stream with <code>ReadableStream</code>." },
  webapp:   { title:"web_app.py - api_chat_stream()", body:"Acquires lock for setup (RAG retrieve + toolkit build), then releases lock and streams. Emits delta/done/error SSE frames." },
  agent:    { title:"AgentScope ReAct Agent", body:"<code>Agent.reply_stream()</code> with <code>stream=True</code>. Up to 6 iterations of Thought|Action|Observation before final answer." },
  ollama:   { title:"Ollama - qwen2.5:3b", body:"Local chat model. Receives messages with tool schemas, produces streaming tokens via <code>OllamaChatModel(stream=True)</code>." },
  mcp:      { title:"MCP Server (stdio)", body:"Subprocess communicating over stdin/stdout. Exposes: list_docs, read_doc, calculate, get_current_datetime (IST). No network port." },
  sse:      { title:"SSE Stream | Browser", body:"<code>StreamingResponse</code> with <code>text/event-stream</code>. Frame types: <code>delta</code> (token), <code>done</code> (metadata), <code>error</code>." },
};

function showNodeDetail(nid) {
  const d = NODE_DETAILS[nid];
  if (!d) return;
  const card = document.getElementById("wfNodeDetail");
  card.style.display = "block";
  document.getElementById("wfNodeDetailTitle").textContent = d.title;
  document.getElementById("wfNodeDetailBody").innerHTML = d.body;
  // Highlight the node
  document.querySelectorAll(".wf-node").forEach(n => n.classList.remove("highlighted"));
  document.querySelector(`.wf-node[data-node="${nid}"]`)?.classList.add("highlighted");
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// â-â- B â-â-
async function activateLoading() {
  const grid = document.getElementById("wfFileGrid");
  if (WF.docs.length === 0 && WF.status) WF.docs = WF.status.docs || [];
  if (WF.docs.length === 0) {
    // Try re-fetching
    try { const r = await fetch("/api/status"); if (r.ok) { const d = await r.json(); WF.docs = d.docs||[]; } } catch {}
  }
  if (WF.docs.length === 0) {
    grid.innerHTML = `<div style="color:var(--text-muted);font-size:12px">No documents found in docs/. Upload files to get started.</div>`;
    return;
  }
  grid.innerHTML = "";
  WF.docs.forEach(doc => {
    const extClass = ["png","jpg","jpeg","webp"].includes(doc.ext) ? "img" : doc.ext;
    const card = document.createElement("div");
    card.className = "wf-file-card";
    card.innerHTML = `<span class="wf-file-ext ${extClass}">${doc.ext}</span><span class="wf-file-name" title="${doc.name}">${doc.name}</span>`;
    card.addEventListener("click", () => selectFileForLoading(doc, card));
    grid.appendChild(card);
  });
}

async function selectFileForLoading(doc, cardEl) {
  document.querySelectorAll(".wf-file-card").forEach(c => c.classList.remove("selected"));
  cardEl.classList.add("selected");

  const extCard = document.getElementById("wfExtractCard");
  extCard.style.display = "block";

  const route = document.getElementById("wfExtractionRoute");
  const preview = document.getElementById("wfTextPreview");
  preview.textContent = "Loading-¦";

  // Show extraction route
  const steps = getExtractionRoute(doc.ext);
  route.innerHTML = steps.map((s, i) => `
    ${i > 0 ? '<span class="wf-route-arrow">|</span>' : ''}
    <span class="wf-route-step active">${s}</span>`).join("");

  // Load text preview
  try {
    const enc = doc.name.split("/").map(encodeURIComponent).join("/");
    const r = await fetch(`/api/docs/${enc}`);
    if (r.ok) {
      const d = await r.json();
      preview.textContent = (d.content || "").slice(0, 1000) + (d.content?.length > 1000 ? "\n-¦(truncated)" : "");
    } else { preview.textContent = "(Could not load preview)"; }
  } catch { preview.textContent = "(Error loading document)"; }
}

function getExtractionRoute(ext) {
  if (ext === "pdf") return ["File open", "pymupdf (text layer)", "pypdf (fallback)", "Tesseract OCR (images)", "Combined text"];
  if (["png","jpg","jpeg","webp"].includes(ext)) return ["File open", "Pillow.Image.open()", "pytesseract.image_to_string()", "Plain text"];
  return ["File open", "UTF-8 read", "Plain text"];
}

// â-â- C â-â-
function setupChunkingLab() {
  const sizeSlider = document.getElementById("wfChunkSizeSlider");
  const overlapSlider = document.getElementById("wfOverlapSlider");
  if (!sizeSlider) return;

  sizeSlider.addEventListener("input", () => {
    WF.chunking.size = parseInt(sizeSlider.value);
    document.getElementById("wfChunkSizeVal").textContent = WF.chunking.size;
    runChunking();
  });
  overlapSlider.addEventListener("input", () => {
    WF.chunking.overlap = parseInt(overlapSlider.value);
    document.getElementById("wfOverlapVal").textContent = WF.chunking.overlap;
    runChunking();
  });

  document.getElementById("wfResetChunkBtn").addEventListener("click", () => {
    const cfg = WF.config || {};
    WF.chunking.size = cfg.chunk_size || 500;
    WF.chunking.overlap = cfg.overlap || 100;
    sizeSlider.value = WF.chunking.size;
    overlapSlider.value = WF.chunking.overlap;
    document.getElementById("wfChunkSizeVal").textContent = WF.chunking.size;
    document.getElementById("wfOverlapVal").textContent = WF.chunking.overlap;
    runChunking();
  });

  // Apply to backend button
  document.getElementById("wfApplyChunkBtn")?.addEventListener("click", async () => {
    const btn = document.getElementById("wfApplyChunkBtn");
    const status = document.getElementById("wfApplyChunkStatus");
    btn.disabled = true;
    btn.textContent = "â³ Re-indexing-¦";
    status.textContent = "";
    wfLog("info", `Applying chunk_size=${WF.chunking.size}, overlap=${WF.chunking.overlap} to backend-¦`);
    try {
      // Update the runtime RAG pipeline parameters then reindex
      const r = await fetch("/api/reindex", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chunk_size: WF.chunking.size, overlap: WF.chunking.overlap }),
      });
      const d = await r.json();
      if (r.ok) {
        status.textContent = `âx Re-indexed ${d.chunks_count} chunks with size=${WF.chunking.size}, overlap=${WF.chunking.overlap}. Note: .env unchanged - restart to revert.`;
        status.style.color = "var(--accent-green)";
        wfLog("info", `Re-index complete: ${d.chunks_count} chunks`);
        // Reset cached embeddings so they reload on next visit
        WF.embedding = { vectors: [], ids: [], shape: [0, 0] };
        WF.projection = { points: [], loaded: false };
      } else {
        throw new Error(d.error || "Re-index failed");
      }
    } catch (err) {
      status.textContent = "âO " + err.message;
      status.style.color = "#B85042";
      wfLog("error", "Apply chunk params failed: " + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "â[!] Apply to backend & re-index";
    }
  });

  // Source doc selector
  document.getElementById("wfChunkSourceSel")?.addEventListener("change", async e => {
    const val = e.target.value;
    if (val === "_sample") {
      WF.chunking.text = SAMPLE_TEXT;
      runChunking();
    } else {
      try {
        const enc = val.split("/").map(encodeURIComponent).join("/");
        const r = await fetch(`/api/docs/${enc}`);
        if (r.ok) {
          const d = await r.json();
          WF.chunking.text = (d.content || SAMPLE_TEXT).slice(0, 5000);
          runChunking();
        }
      } catch { WF.chunking.text = SAMPLE_TEXT; runChunking(); }
    }
  });
}

function activateChunking() {
  const cfg = WF.config || {};
  WF.chunking.size = cfg.chunk_size || 500;
  WF.chunking.overlap = cfg.overlap || 100;
  const ss = document.getElementById("wfChunkSizeSlider");
  const os = document.getElementById("wfOverlapSlider");
  if (ss) { ss.value = WF.chunking.size; document.getElementById("wfChunkSizeVal").textContent = WF.chunking.size; }
  if (os) { os.value = WF.chunking.overlap; document.getElementById("wfOverlapVal").textContent = WF.chunking.overlap; }
  WF.chunking.text = SAMPLE_TEXT;

  // Populate doc source selector
  const sel = document.getElementById("wfChunkSourceSel");
  if (sel && WF.docs.length > 0) {
    // Clear all except sample
    sel.innerHTML = '<option value="_sample">Sample text (built-in)</option>';
    WF.docs.forEach(doc => {
      const opt = document.createElement("option");
      opt.value = doc.name;
      opt.textContent = doc.name;
      sel.appendChild(opt);
    });
  }

  runChunking();
}

function runChunking() {
  const { size, overlap, text } = WF.chunking;
  if (overlap >= size) { WF.chunking.overlap = size - 50; }
  const chunks = chunkTextJS(text, size, overlap);
  WF.chunking.chunks = chunks;

  // Stats
  const total = chunks.length;
  const avgLen = total ? Math.round(chunks.reduce((s,c)=>s+c.text.length,0)/total) : 0;
  const overlapPct = size > 0 ? Math.round(overlap/size*100) : 0;
  const batches = Math.ceil(total/16);
  document.getElementById("wfTotalChunks").textContent = total;
  document.getElementById("wfAvgLen").textContent = avgLen;
  document.getElementById("wfOverlapPct").textContent = overlapPct + "%";
  document.getElementById("wfEmbedBatches").textContent = batches;

  // Visual
  renderChunkVis(text, chunks);

  // List
  const list = document.getElementById("wfChunkList");
  list.innerHTML = "";
  chunks.slice(0, 20).forEach((ch, i) => {
    const div = document.createElement("div");
    div.className = "wf-chunk-item";
    div.innerHTML = `<div class="wf-chunk-item-head">
      <span class="wf-chunk-index-pill">#${i}</span>
      <span class="wf-chunk-meta">chars ${ch.start}" ${ch.end} . len ${ch.text.length}</span>
    </div>
    <div style="font-size:12px;color:var(--text-secondary)">${escapeHtmlWF(ch.text.slice(0,120))}${ch.text.length>120?"-¦":""}</div>`;
    list.appendChild(div);
  });
  if (chunks.length > 20) {
    const more = document.createElement("div");
    more.style.cssText = "font-size:11px;color:var(--text-muted);text-align:center;padding:6px";
    more.textContent = `-¦ and ${chunks.length - 20} more chunks`;
    list.appendChild(more);
  }
}

function chunkTextJS(text, chunkSize, overlap) {
  const cleaned = text.trim();
  if (!cleaned || chunkSize <= 0) return [];
  if (cleaned.length <= chunkSize) return [{ text: cleaned, start: 0, end: cleaned.length }];

  const chunks = [];
  let start = 0;
  const stepFloor = Math.max(1, chunkSize - overlap);
  while (start < cleaned.length) {
    let end = Math.min(start + chunkSize, cleaned.length);
    if (end < cleaned.length) {
      const half = start + Math.floor(chunkSize / 2);
      const nlPos = cleaned.lastIndexOf("\n", end);
      const spPos = cleaned.lastIndexOf("-", end);
      const best = Math.max(nlPos > half ? nlPos : -1, spPos > half ? spPos : -1);
      if (best > start) end = best;
    }
    const piece = cleaned.slice(start, end).trim();
    if (piece) chunks.push({ text: piece, start, end });
    if (end >= cleaned.length) break;
    start = Math.max(start + stepFloor, end - overlap);
  }
  return chunks;
}

function renderChunkVis(text, chunks) {
  const vis = document.getElementById("wfChunkVis");
  if (!vis) return;
  // Build a character-level coloring array
  const colors = new Array(text.length).fill(-1);
  chunks.forEach((ch, ci) => {
    for (let i = ch.start; i < Math.min(ch.end, text.length); i++) {
      // If already colored | overlap
      colors[i] = ci % 5;
    }
  });

  // Find overlap regions (chars covered by >1 chunk)
  const overlap = new Array(text.length).fill(false);
  if (chunks.length > 1) {
    for (let ci = 1; ci < chunks.length; ci++) {
      const prev = chunks[ci-1], cur = chunks[ci];
      for (let i = cur.start; i < Math.min(prev.end, cur.end, text.length); i++) {
        overlap[i] = true;
      }
    }
  }

  // Render as spans (only first 2000 chars for perf)
  const displayText = text.slice(0, 2000);
  let html = "";
  let i = 0;
  while (i < displayText.length) {
    // Find run of same color+overlap
    const col = colors[i];
    const ov = overlap[i];
    let j = i + 1;
    while (j < displayText.length && colors[j] === col && overlap[j] === ov) j++;
    const slice = escapeHtmlWF(displayText.slice(i, j));
    const cls = col >= 0 ? `chunk-color-${col}` : "";
    const ovCls = ov ? " chunk-overlap-mark" : "";
    html += `<span class="wf-chunk-token ${cls}${ovCls}">${slice}</span>`;
    i = j;
  }
  if (text.length > 2000) html += `<span style="color:var(--text-muted)"> -¦(first 2000 chars shown)</span>`;
  vis.innerHTML = html;
}

// â-â- D â-â-
function setupEmbeddingModule() {
  const sel = document.getElementById("wfEmbedChunkSel");
  if (!sel) return;
  sel.addEventListener("change", renderEmbeddingViz);

  // Custom text embed button
  document.getElementById("wfEmbedCustomBtn")?.addEventListener("click", async () => {
    const inp = document.getElementById("wfEmbedCustomInput");
    const note = document.getElementById("wfEmbedCustomNote");
    const text = inp?.value?.trim();
    if (!text) return;
    if (note) note.textContent = "â³ Embedding-¦";
    wfLog("info", `Custom embed request: "${text.slice(0,50)}"`);
    try {
      // Use the query-trace endpoint to get a real embedding indirectly
      // (we ask it to retrieve with this text as the query, so it embeds it)
      const r = await fetch("/api/workflow/query-trace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text, top_k: 1 }),
      });
      if (r.ok) {
        // For custom text, show a note - we don't get back the raw vector but we
        // confirm it was embedded and show it found something
        const d = await r.json();
        if (note) note.textContent = `âx Text embedded via nomic-embed-text. Found ${(d.chunks||[]).length} similar chunk(s). Vector visualization shows a stored chunk - your text's vector isn't stored in ChromaDB.`;
        document.getElementById("wfEmbedTextSnip").textContent = text.slice(0, 60) + (text.length > 60 ? "-¦" : "");
        wfLog("info", `Custom text embedded, top match: ${d.chunks?.[0]?.source || "none"}`);
      } else { throw new Error("HTTP " + r.status); }
    } catch (err) {
      if (note) note.textContent = "âO " + err.message;
      wfLog("error", "Custom embed failed: " + err.message);
    }
  });
}

async function activateEmbedding() {
  await loadEmbeddings();
  // Populate selector
  const sel = document.getElementById("wfEmbedChunkSel");
  if (!sel) return;
  sel.innerHTML = "";
  if (WF.embedding.ids && WF.embedding.ids.length > 0) {
    WF.embedding.ids.forEach((id, i) => {
      const opt = document.createElement("option");
      opt.value = i;
      opt.textContent = `Chunk ${i}: ${id.slice(0,50)}`;
      sel.appendChild(opt);
    });
  } else {
    sel.innerHTML = '<option value="0">Sample chunk 0</option>';
  }

  // Batch calc
  const totalChunks = WF.config?.chunks_count || WF.embedding.shape?.[0] || 0;
  document.getElementById("wfBatchCalc").textContent =
    `${Math.ceil(totalChunks/16)} batches for ${totalChunks} chunks`;

  renderEmbeddingViz();
}

function renderEmbeddingViz() {
  const idx = parseInt(document.getElementById("wfEmbedChunkSel")?.value || 0);
  const vec = WF.embedding.vectors?.[idx];
  const meta = WF.embedding.metadata?.[idx];

  // Text snip
  const snip = document.getElementById("wfEmbedTextSnip");
  if (snip && meta) snip.textContent = `${meta.source} #${meta.chunk_index}`;

  if (!vec) return;

  document.getElementById("wfEmbedShape").textContent = `${vec.length} dims`;

  // Bar chart (canvas)
  const canvas = document.getElementById("wfVectorCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const display = vec.slice(0, 128);
  const barW = W / display.length;
  const maxAbs = Math.max(...display.map(Math.abs), 0.001);

  display.forEach((v, i) => {
    const h = Math.abs(v) / maxAbs * (H / 2 - 4);
    const x = i * barW;
    const y = v >= 0 ? H/2 - h : H/2;
    ctx.fillStyle = v >= 0 ? "#641F32" : "#3D6B4F";
    ctx.fillRect(x + 0.5, y, Math.max(barW - 1, 1), h);
  });
  // Centre line
  ctx.strokeStyle = "#D6D1C8";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, H/2); ctx.lineTo(W, H/2); ctx.stroke();

  // Hover tooltip
  canvas.onmousemove = e => {
    const rect = canvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) / rect.width * canvas.width;
    const dimIdx = Math.floor(mx / barW);
    if (dimIdx >= 0 && dimIdx < display.length) {
      document.getElementById("wfVectorTip").textContent = `dim[${dimIdx}] = ${display[dimIdx].toFixed(5)}`;
    }
  };

  // Heatmap strip (canvas)
  const hCanvas = document.getElementById("wfHeatmapCanvas");
  if (!hCanvas) return;
  const hCtx = hCanvas.getContext("2d");
  const HW = hCanvas.width, HH = hCanvas.height;
  const heat = vec.slice(0, 256);
  const hBarW = HW / heat.length;
  const hMax = Math.max(...heat.map(Math.abs), 0.001);

  heat.forEach((v, i) => {
    const t = v / hMax; // -1 to 1
    const r = t > 0 ? Math.round(t * 180 + 50) : 50;
    const b = t < 0 ? Math.round(-t * 180 + 50) : 50;
    const g = 50;
    hCtx.fillStyle = `rgb(${r},${g},${b})`;
    hCtx.fillRect(i * hBarW, 0, Math.max(hBarW, 1), HH);
  });

  hCanvas.onmousemove = e => {
    const rect = hCanvas.getBoundingClientRect();
    const mx = (e.clientX - rect.left) / rect.width * hCanvas.width;
    const dimIdx = Math.floor(mx / hBarW);
    if (dimIdx >= 0 && dimIdx < heat.length) {
      document.getElementById("wfHeatmapTip").textContent = `dim[${dimIdx}] = ${heat[dimIdx].toFixed(5)}`;
    }
  };
}

// â-â- E (Matrix) â-â-
async function activateMatrix() {
  await loadEmbeddings();
  const vecs = WF.embedding.vectors || [];
  const shape = WF.embedding.shape || [vecs.length, vecs[0]?.length || 0];
  document.getElementById("wfMatrixShape").textContent =
    `${shape[0]} Ã- ${shape[1]}`;

  if (vecs.length === 0) {
    document.getElementById("wfMatrix3dInfo").textContent = "0";
    document.getElementById("wfMatrix3dDims").textContent = "0";
    return;
  }

  // Sample for 3D view: max 40 chunks Ã- 64 dims
  const MAX_ROWS = 40, MAX_DIMS = 64;
  const rows3d = Math.min(vecs.length, MAX_ROWS);
  const dims3d = Math.min(vecs[0]?.length || 0, MAX_DIMS);
  const data3d = vecs.slice(0, rows3d).map(v => v.slice(0, dims3d));

  document.getElementById("wfMatrix3dInfo").textContent = rows3d;
  document.getElementById("wfMatrix3dDims").textContent = dims3d;

  const allVals = data3d.flat();
  const maxAbs = Math.max(...allVals.map(Math.abs), 0.001);

  wfLog("info", `Matrix 3D: ${rows3d} chunks Ã- ${dims3d} dims, maxAbs=${maxAbs.toFixed(3)}`);

  // â-â- 2D heatmap â-â-
  const canvas2d = document.getElementById("wfMatrixCanvas");
  if (canvas2d) {
    const W2 = canvas2d.clientWidth || 800;
    canvas2d.width = W2;
    const rows2d = vecs.length, cols2d = vecs[0]?.length || 0;
    const cellH2 = Math.max(2, Math.floor(280 / rows2d));
    canvas2d.height = rows2d * cellH2;
    const ctx2 = canvas2d.getContext("2d");
    const cellW2 = W2 / cols2d;
    vecs.forEach((row, ri) => {
      row.forEach((v, ci) => {
        const t = v / maxAbs;
        const r = t > 0 ? Math.round(t * 200 + 30) : 30;
        const b = t < 0 ? Math.round(-t * 200 + 30) : 30;
        ctx2.fillStyle = `rgb(${r},30,${b})`;
        ctx2.fillRect(ci * cellW2, ri * cellH2, Math.max(cellW2, 1), cellH2);
      });
    });
    const tooltip2 = document.getElementById("wfMatrixTooltip");
    canvas2d.addEventListener("mousemove", e => {
      const rect = canvas2d.getBoundingClientRect();
      const mx = (e.clientX - rect.left) / rect.width * W2;
      const my = (e.clientY - rect.top) / rect.height * canvas2d.height;
      const ci = Math.floor(mx / cellW2), ri = Math.floor(my / cellH2);
      if (ri >= 0 && ri < rows2d && ci >= 0 && ci < cols2d && tooltip2) {
        tooltip2.style.display = "block";
        tooltip2.style.left = (e.clientX + 10) + "px";
        tooltip2.style.top = (e.clientY - 30) + "px";
        tooltip2.textContent = `chunk ${ri}, dim ${ci} = ${vecs[ri][ci].toFixed(4)}`;
      }
    });
    canvas2d.addEventListener("mouseleave", () => { if (tooltip2) tooltip2.style.display = "none"; });
    canvas2d.addEventListener("click", e => {
      const rect = canvas2d.getBoundingClientRect();
      const my = (e.clientY - rect.top) / rect.height * canvas2d.height;
      const ri = Math.floor(my / (canvas2d.height / rows2d));
      if (ri >= 0 && ri < rows2d) {
        const meta = WF.embedding.metadata?.[ri];
        const card = document.getElementById("wfMatrixChunkCard");
        if (card) card.style.display = "block";
        const txt = document.getElementById("wfMatrixChunkText");
        if (txt) txt.textContent = meta ? `${meta.source} - chunk #${meta.chunk_index}` : `Row ${ri}`;
      }
    });
  }

  // â-â- 3D rotating bar chart â-â-
  const canvas3d = document.getElementById("wfMatrix3dCanvas");
  if (!canvas3d) return;

  // Camera state
  const cam = { rotX: 0.4, rotY: -0.6, zoom: 1.0, dragging: false, lastX: 0, lastY: 0 };

  // â-â- Pure JS 3D math â-â-
  function mulMat(a, b) {
    // 4Ã-4 matrix multiply (row-major)
    const r = new Float32Array(16);
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++)
        for (let k = 0; k < 4; k++)
          r[i*4+j] += a[i*4+k] * b[k*4+j];
    return r;
  }

  function rotX(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return new Float32Array([1,0,0,0, 0,c,-s,0, 0,s,c,0, 0,0,0,1]);
  }
  function rotY(a) {
    const c = Math.cos(a), s = Math.sin(a);
    return new Float32Array([c,0,s,0, 0,1,0,0, -s,0,c,0, 0,0,0,1]);
  }

  function transform(m, x, y, z) {
    return {
      x: m[0]*x + m[1]*y + m[2]*z + m[3],
      y: m[4]*x + m[5]*y + m[6]*z + m[7],
      z: m[8]*x + m[9]*y + m[10]*z + m[11],
    };
  }

  function project(pt, W, H, fov=600) {
    const scale = fov / (fov + pt.z * cam.zoom * 80 + 200) * cam.zoom;
    return {
      sx: W/2 + pt.x * scale * 1.4,
      sy: H/2 - pt.y * scale * 1.4,
      scale,
    };
  }

  function valToColor(v, maxA) {
    const t = v / maxA;
    if (t > 0) {
      const i = Math.min(255, Math.round(t * 220));
      return `rgb(${180+i*0.3|0},${40+i*0.1|0},${40+i*0.1|0})`;
    } else {
      const i = Math.min(255, Math.round(-t * 220));
      return `rgb(${40+i*0.1|0},${40+i*0.1|0},${180+i*0.3|0})`;
    }
  }

  function draw() {
    const W = canvas3d.clientWidth || 800;
    canvas3d.width = W;
    const H = 420;
    canvas3d.height = H;
    const ctx = canvas3d.getContext("2d");
    ctx.fillStyle = "#1a1612";
    ctx.fillRect(0, 0, W, H);

    const M = mulMat(rotY(cam.rotY), rotX(cam.rotX));

    // Normalised grid coords: chunk [0..1], dim [0..1], value [-1..1]
    const nChunk = rows3d, nDim = dims3d;
    const barW = 0.8 / nChunk, barD = 0.8 / nDim;

    // Build bars and sort back-to-front for painter's algorithm
    const bars = [];
    for (let ci = 0; ci < nChunk; ci++) {
      for (let di = 0; di < nDim; di++) {
        const v = data3d[ci][di];
        const nx = (ci / nChunk - 0.5) * 2;
        const nz = (di / nDim - 0.5) * 2;
        const ny = v / maxAbs;         // height [-1,1]
        const pt = transform(M, nx, 0, nz);
        bars.push({ ci, di, v, nx, nz, ny, sortZ: pt.z });
      }
    }
    bars.sort((a, b) => b.sortZ - a.sortZ);

    // Draw axes first
    const axisLines = [
      { from:[-1,0,-1], to:[1,0,-1],  label:"X: Chunk Index",  color:"rgba(255,200,100,0.85)" },
      { from:[-1,0,-1], to:[-1,0,1],  label:"Z: Dimension",    color:"rgba(100,200,255,0.85)" },
      { from:[-1,0,-1], to:[-1,1,-1], label:"Y: Embed Value",  color:"rgba(100,255,150,0.85)" },
      { from:[-1,-1,-1],to:[1,-1,-1], label:"",                color:"rgba(255,255,255,0.08)" },
      { from:[-1,-1,-1],to:[-1,-1,1], label:"",                color:"rgba(255,255,255,0.08)" },
    ];

    axisLines.forEach(ax => {
      const [x0,y0,z0] = ax.from, [x1,y1,z1] = ax.to;
      const p0 = transform(M,x0,y0,z0), p1 = transform(M,x1,y1,z1);
      const s0 = project(p0,W,H), s1 = project(p1,W,H);
      ctx.beginPath();
      ctx.moveTo(s0.sx, s0.sy);
      ctx.lineTo(s1.sx, s1.sy);
      ctx.strokeStyle = ax.color;
      ctx.lineWidth = ax.label ? 1.5 : 0.5;
      ctx.stroke();
      if (ax.label) {
        ctx.fillStyle = ax.color;
        ctx.font = "bold 12px JetBrains Mono, monospace";
        ctx.shadowColor = "rgba(0,0,0,0.6)";
        ctx.shadowBlur = 3;
        ctx.fillText(ax.label, s1.sx + 6, s1.sy + 4);
        ctx.shadowBlur = 0;
      }
    });

    // Draw bars
    bars.forEach(bar => {
      const { ci, di, v, nx, nz, ny } = bar;
      const bw = barW * 1.9, bd = barD * 1.9;
      const x0 = nx - bw/2, x1 = nx + bw/2;
      const z0 = nz - bd/2, z1 = nz + bd/2;
      const yBottom = -0.02, yTop = Math.max(ny, -0.02);

      // 3 visible faces: top, front, right
      const tl = transform(M, x0, yTop, z0);
      const tr = transform(M, x1, yTop, z0);
      const br_top = transform(M, x1, yTop, z1);
      const bl_top = transform(M, x0, yTop, z1);
      const tl_b = transform(M, x0, yBottom, z0);
      const tr_b = transform(M, x1, yBottom, z0);
      const br_b = transform(M, x1, yBottom, z1);
      const bl_b = transform(M, x0, yBottom, z1);

      const col = valToColor(v, maxAbs);
      const pts = [tl, tr, br_top, bl_top, tl_b, tr_b, br_b, bl_b].map(p => project(p,W,H));

      function face(indices, brightness) {
        ctx.beginPath();
        indices.forEach((idx, i) => {
          i === 0 ? ctx.moveTo(pts[idx].sx, pts[idx].sy) : ctx.lineTo(pts[idx].sx, pts[idx].sy);
        });
        ctx.closePath();
        // Tint brightness
        const m = Math.round(brightness * 255);
        if (v > 0) ctx.fillStyle = `rgba(${m},${Math.round(m*0.18)},${Math.round(m*0.18)},0.9)`;
        else       ctx.fillStyle = `rgba(${Math.round(m*0.18)},${Math.round(m*0.18)},${m},0.9)`;
        ctx.fill();
        ctx.strokeStyle = "rgba(0,0,0,0.25)";
        ctx.lineWidth = 0.4;
        ctx.stroke();
      }

      const absV = Math.abs(v / maxAbs);
      if (absV > 0.01) {
        face([0,1,2,3], 0.75 + absV*0.25);  // top
        face([0,1,5,4], 0.55 + absV*0.2);   // front
        face([1,2,6,5], 0.40 + absV*0.2);   // right
      }
    });

    // Tick labels on X axis
    ctx.fillStyle = "rgba(255,230,180,0.6)";
    ctx.font = "9px JetBrains Mono, monospace";
    for (let ci = 0; ci < nChunk; ci += Math.max(1, Math.floor(nChunk/8))) {
      const nx2 = (ci / nChunk - 0.5) * 2;
      const p = transform(M, nx2, -0.05, -1);
      const s = project(p, W, H);
      ctx.fillText(ci, s.sx - 5, s.sy + 12);
    }
    // Tick labels on Z axis
    ctx.fillStyle = "rgba(100,200,255,0.6)";
    for (let di = 0; di < nDim; di += Math.max(1, Math.floor(nDim/8))) {
      const nz2 = (di / nDim - 0.5) * 2;
      const p = transform(M, -1, -0.05, nz2);
      const s = project(p, W, H);
      ctx.fillText(di, s.sx - 14, s.sy);
    }
  }

  // Initial draw
  draw();

  // Mouse interaction
  canvas3d.addEventListener("mousedown", e => {
    cam.dragging = true;
    cam.lastX = e.clientX;
    cam.lastY = e.clientY;
    canvas3d.style.cursor = "grabbing";
    e.preventDefault();
  });
  document.addEventListener("mousemove", e => {
    if (!cam.dragging) return;
    const dx = e.clientX - cam.lastX;
    const dy = e.clientY - cam.lastY;
    cam.rotY += dx * 0.01;
    cam.rotX += dy * 0.01;
    cam.rotX = Math.max(-Math.PI/2, Math.min(Math.PI/2, cam.rotX));
    cam.lastX = e.clientX;
    cam.lastY = e.clientY;
    draw();
  });
  document.addEventListener("mouseup", () => {
    if (cam.dragging) { cam.dragging = false; canvas3d.style.cursor = "grab"; }
  });
  canvas3d.addEventListener("wheel", e => {
    e.preventDefault();
    cam.zoom = Math.max(0.3, Math.min(3.0, cam.zoom * (1 - e.deltaY * 0.001)));
    draw();
  }, { passive: false });

  // Touch support
  let lastTouchDist = 0;
  canvas3d.addEventListener("touchstart", e => {
    if (e.touches.length === 1) { cam.dragging = true; cam.lastX = e.touches[0].clientX; cam.lastY = e.touches[0].clientY; }
    if (e.touches.length === 2) { lastTouchDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); }
    e.preventDefault();
  }, { passive: false });
  canvas3d.addEventListener("touchmove", e => {
    if (e.touches.length === 1 && cam.dragging) {
      cam.rotY += (e.touches[0].clientX - cam.lastX) * 0.012;
      cam.rotX += (e.touches[0].clientY - cam.lastY) * 0.012;
      cam.rotX = Math.max(-Math.PI/2, Math.min(Math.PI/2, cam.rotX));
      cam.lastX = e.touches[0].clientX; cam.lastY = e.touches[0].clientY;
      draw();
    }
    if (e.touches.length === 2) {
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      cam.zoom = Math.max(0.3, Math.min(3.0, cam.zoom * (d / lastTouchDist)));
      lastTouchDist = d; draw();
    }
    e.preventDefault();
  }, { passive: false });
  canvas3d.addEventListener("touchend", () => { cam.dragging = false; });

  // Hover tooltip for 3D
  canvas3d.addEventListener("mousemove", e => {
    // We can't easily reverse-project to find exact bar; show generic tip
    const tip = document.getElementById("wfMatrix3dTip");
    if (tip) {
      tip.style.display = "block";
      tip.style.left = (e.offsetX + 12) + "px";
      tip.style.top = (e.offsetY - 24) + "px";
      tip.textContent = `Rotate: drag  |  Zoom: scroll`;
    }
  });
  canvas3d.addEventListener("mouseleave", () => {
    const tip = document.getElementById("wfMatrix3dTip");
    if (tip) tip.style.display = "none";
  });

  // 2D/3D toggle buttons
  document.getElementById("wfMatrix2dBtn")?.addEventListener("click", () => {
    document.getElementById("wfMatrix3dPane").style.display = "none";
    document.getElementById("wfMatrix2dPane").style.display = "block";
    document.getElementById("wfMatrix2dBtn").classList.add("active");
    document.getElementById("wfMatrix3dBtn").classList.remove("active");
  });
  document.getElementById("wfMatrix3dBtn")?.addEventListener("click", () => {
    document.getElementById("wfMatrix2dPane").style.display = "none";
    document.getElementById("wfMatrix3dPane").style.display = "block";
    document.getElementById("wfMatrix3dBtn").classList.add("active");
    document.getElementById("wfMatrix2dBtn").classList.remove("active");
    draw(); // redraw in case canvas was resized
  });

  wfLog("info", `Matrix 3D ready: ${rows3d} chunks Ã- ${dims3d} dims`);
}

// â-â- E (Vector Space) â-â-
async function activateVectorSpace() {
  await loadProjection();
  const canvas = document.getElementById("wfScatterCanvas");
  if (!canvas) return;
  renderScatter();
}

function renderScatter() {
  const canvas = document.getElementById("wfScatterCanvas");
  if (!canvas) return;
  const pts = WF.projection.points || [];
  const W = canvas.clientWidth || 600;
  const H = 400;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");

  if (pts.length === 0) {
    ctx.fillStyle = "#6E6560";
    ctx.font = "13px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("No projection data available.", W/2, H/2 - 10);
    ctx.fillText("Index documents first, then reopen this module.", W/2, H/2 + 10);
    return;
  }

  wfLog("info", `Scatter plot: ${pts.length} points`);

  // Gather unique files for coloring
  const files = [...new Set(pts.map(p => p.source))];
  const colorMap = {};
  files.forEach((f,i) => colorMap[f] = FILE_COLORS[i % FILE_COLORS.length]);

  // Build legend
  const legend = document.getElementById("wfScatterLegend");
  if (legend) {
    legend.innerHTML = "";
    files.forEach(f => {
      if (WF.scatter.hiddenFiles.has(f)) return;
      const item = document.createElement("div");
      item.className = "wf-legend-item";
      item.innerHTML = `<span class="wf-legend-dot" style="background:${colorMap[f]}"></span>${f.length > 20 ? f.slice(-20) : f}`;
      item.addEventListener("click", () => {
        WF.scatter.hiddenFiles.has(f) ? WF.scatter.hiddenFiles.delete(f) : WF.scatter.hiddenFiles.add(f);
        renderScatter();
      });
      legend.appendChild(item);
    });
  }

  // Scale
  const xs = pts.map(p=>p.x), ys = pts.map(p=>p.y);
  const minX=Math.min(...xs), maxX=Math.max(...xs), minY=Math.min(...ys), maxY=Math.max(...ys);
  const pad = 24;
  const scaleX = p => pad + (p - minX) / (maxX - minX + 1e-9) * (W - pad*2);
  const scaleY = p => pad + (p - minY) / (maxY - minY + 1e-9) * (H - pad*2);

  ctx.clearRect(0, 0, W, H);

  pts.forEach(p => {
    if (WF.scatter.hiddenFiles.has(p.source)) return;
    ctx.beginPath();
    ctx.arc(scaleX(p.x), scaleY(p.y), 4, 0, Math.PI*2);
    ctx.fillStyle = colorMap[p.source] || "#888";
    ctx.globalAlpha = 0.7;
    ctx.fill();
    ctx.globalAlpha = 1;
  });
}

// â-â- F â-â-
function activateStorage() {
  const cfg = WF.config || {};
  const status = WF.status?.rag || {};
  document.getElementById("wfChromaCount").textContent = status.chunks_count ?? cfg.chunks_count ?? "-";
  document.getElementById("wfChromaDocs").textContent = WF.docs.length || "-";
  document.getElementById("wfChromaPath").textContent = cfg.persist_dir || ".chroma_db";

  // Populate doc selector
  const sel = document.getElementById("wfStorageDocSel");
  if (sel && WF.docs.length > 0) {
    sel.innerHTML = '<option value=""> " any document  "</option>';
    WF.docs.forEach(doc => {
      const opt = document.createElement("option");
      opt.value = doc.name;
      opt.textContent = doc.name;
      sel.appendChild(opt);
    });
  }

  // Wire load button
  document.getElementById("wfStorageLoadBtn")?.addEventListener("click", async () => {
    const source = document.getElementById("wfStorageDocSel")?.value || "";
    wfLog("info", `Loading ChromaDB record for: ${source || "(any)"}`);
    try {
      const url = "/api/workflow/record" + (source ? `?source=${encodeURIComponent(source)}` : "");
      const r = await fetch(url);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      document.getElementById("wfRecId").textContent = d.id;
      document.getElementById("wfRecDoc").textContent = d.document + (d.document.length >= 300 ? "-¦" : "");
      document.getElementById("wfRecEmbed").textContent = `[${d.embedding.map(v=>v.toFixed(4)).join(", ")}, -¦ ${d.dims} floats total]`;
      document.getElementById("wfRecSource").textContent = d.source;
      document.getElementById("wfRecChunkIdx").textContent = d.chunk_index;
      wfLog("info", `Record loaded: ${d.id}`);
    } catch (err) {
      document.getElementById("wfRecId").textContent = "Error: " + err.message;
      wfLog("error", "Storage record load failed: " + err.message);
    }
  });

  // Auto-load first record on activate
  document.getElementById("wfStorageLoadBtn")?.click();
}

// â-â- G â-â-
function setupPromptModule() {
  const btn = document.getElementById("wfPromptAssembleBtn");
  if (!btn) return;
  btn.addEventListener("click", assemblePrompt);
  document.getElementById("wfPromptRagToggle")?.addEventListener("change", assemblePrompt);

  // Auto-assemble on input with 600ms debounce
  let debounceTimer;
  document.getElementById("wfPromptQueryInput")?.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(assemblePrompt, 600);
  });
}

function activatePrompt() { assemblePrompt(); }

async function assemblePrompt() {
  const question = document.getElementById("wfPromptQueryInput")?.value?.trim() || "";
  const ragOn = document.getElementById("wfPromptRagToggle")?.checked ?? true;
  const box = document.getElementById("wfPromptBox");
  if (!box) return;

  if (!question) {
    box.textContent = "Type a question above-¦";
    document.getElementById("wfPromptCounter").textContent = "0 chars";
    return;
  }

  if (!ragOn) {
    box.innerHTML = `<span class="wf-prompt-section question">${escapeHtmlWF(question)}</span>`;
    document.getElementById("wfPromptCounter").textContent = question.length + " chars";
    document.getElementById("wfPromptChunksCard").style.display = "none";
    return;
  }

  const spinner = document.getElementById("wfPromptSpinner");
  if (spinner) spinner.style.display = "inline";
  box.textContent = "Retrieving-¦";

  try {
    const r = await fetch("/api/workflow/query-trace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, top_k: 3 }),
    });
    if (r.ok) {
      const d = await r.json();
      const contextText = d.prompt.split("User Question:")[0] || "";
      const questionText = "User Question: " + question;
      const instructionText = "\n\nAnswer using the retrieved context above, citing the relevant source filenames.";
      box.innerHTML =
        `<span class="wf-prompt-section context">${escapeHtmlWF(contextText)}</span>` +
        `<span class="wf-prompt-section question">${escapeHtmlWF(questionText)}</span>` +
        `<span class="wf-prompt-section instruction">${escapeHtmlWF(instructionText)}</span>`;
      document.getElementById("wfPromptCounter").textContent = (d.prompt||"").length + " chars";
      wfLog("info", `Prompt assembled: ${(d.prompt||"").length} chars, ${(d.chunks||[]).length} chunks`);

      const chunksCard = document.getElementById("wfPromptChunksCard");
      const chunksEl = document.getElementById("wfPromptChunks");
      if (d.chunks && d.chunks.length > 0 && chunksCard && chunksEl) {
        chunksCard.style.display = "block";
        chunksEl.innerHTML = "";
        d.chunks.forEach(c => {
          const div = document.createElement("div");
          div.className = "wf-chunk-item";
          div.innerHTML = `<div class="wf-chunk-item-head">
            <span class="wf-chunk-index-pill">#${c.chunk_index}</span>
            <span style="font-size:11px;color:var(--accent-burgundy);font-family:var(--font-mono)">${escapeHtmlWF(c.source)}</span>
            <span class="wf-chunk-meta">L2=${c.distance}</span>
          </div>
          <div style="font-size:12px;color:var(--text-secondary);margin-top:4px">${escapeHtmlWF(c.text.slice(0,150))}-¦</div>`;
          chunksEl.appendChild(div);
        });
      } else if (chunksCard) {
        chunksCard.style.display = "none";
      }
    } else { throw new Error("HTTP " + r.status); }
  } catch (err) {
    const mock = `Retrieved Local Document Context:\n[1] Source: local_rag_architecture.md (chunk 0)\nThe RAG pipeline uses chunk_size=500, chunk_overlap=100 by default-¦\n\nUser Question: ${question}\n\nAnswer using the retrieved context above, citing the relevant source filenames.`;
    box.innerHTML = `<span class="wf-prompt-section context">${escapeHtmlWF(mock)}</span>`;
    document.getElementById("wfPromptCounter").textContent = mock.length + " chars (demo)";
    document.getElementById("wfPromptChunksCard").style.display = "none";
    wfLog("warn", "Prompt assembly fallback: " + err.message);
  } finally {
    if (spinner) spinner.style.display = "none";
  }
}

// â-â- H â-â-
function setupAgentModule() {
  document.getElementById("wfAnimateReactBtn")?.addEventListener("click", animateReactLoop);
  document.getElementById("wfResetReactBtn")?.addEventListener("click", resetReactLoop);

  // Build tool cards
  const grid = document.getElementById("wfToolGrid");
  if (!grid) return;
  grid.innerHTML = "";
  TOOL_DEFS.forEach(tool => {
    const card = document.createElement("div");
    card.className = "wf-tool-card";
    const inputHtml = tool.inputField ? `
      <div style="margin-bottom:8px">
        <div style="font-size:10px;color:var(--text-muted);margin-bottom:3px">${tool.inputField.label}</div>
        <input class="wf-tool-input" data-tool="${tool.name}" type="text"
          placeholder="${tool.inputField.placeholder}"
          value="${tool.inputField.default || ''}"
          style="width:100%;padding:6px 8px;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);background:var(--bg-surface);font-size:12px;font-family:var(--font-mono);color:var(--text-primary);outline:none">
      </div>` : "";
    card.innerHTML = `
      <div class="wf-tool-name">${tool.name}</div>
      <div class="wf-tool-sig">${tool.sig}</div>
      <div class="wf-tool-desc">${tool.desc}</div>
      ${inputHtml}
      <button class="wf-try-btn" data-tool="${tool.name}">> Try it (live)</button>
      <div class="wf-tool-result" id="wfToolResult-${tool.name}"> "</div>
    `;
    card.querySelector(".wf-try-btn").addEventListener("click", () => runTool(tool, card));
    grid.appendChild(card);
  });
}

async function runTool(tool, cardEl) {
  const resultEl = document.getElementById(`wfToolResult-${tool.name}`);
  if (!resultEl) return;
  resultEl.textContent = "Running-¦";
  wfLog("info", `MCP tool call: ${tool.name}`);
  try {
    // Build args from input field if present
    let body = tool.body ? { ...tool.body } : { tool: tool.name, args: {} };
    if (tool.inputField && cardEl) {
      const inp = cardEl.querySelector(`.wf-tool-input[data-tool="${tool.name}"]`);
      const val = inp?.value?.trim() || "";
      body = { tool: tool.name, args: { [tool.inputField.label]: val } };
      if (tool.name === "search_knowledge_base") {
        body.args.top_k = 3;
      }
    }

    const r = await fetch("/api/workflow/tool", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = await r.json();
    if (!r.ok) {
      resultEl.textContent = "Error: " + (d.error || r.status);
      wfLog("error", `Tool ${tool.name} error: ${d.error}`);
      return;
    }
    const res = d.result;
    if (Array.isArray(res)) {
      resultEl.textContent = JSON.stringify(res, null, 2);
    } else {
      resultEl.textContent = typeof res === "string" ? res : JSON.stringify(res, null, 2);
    }
    wfLog("info", `Tool ${tool.name} | ${typeof res === "string" ? res.slice(0,80) : JSON.stringify(res).slice(0,80)}`);
  } catch (err) {
    resultEl.textContent = "Network error: " + err.message;
    wfLog("error", `Tool ${tool.name} network error: ${err.message}`);
  }
}

let reactAnimTimer = null;
function animateReactLoop() {
  resetReactLoop();
  const steps = document.querySelectorAll(".wf-react-step");
  let i = 0;
  function next() {
    if (i > 0) steps[i-1]?.classList.replace("active","done");
    if (i >= steps.length) return;
    steps[i].classList.add("active");
    i++;
    reactAnimTimer = setTimeout(next, 1200);
  }
  next();
}

function resetReactLoop() {
  clearTimeout(reactAnimTimer);
  document.querySelectorAll(".wf-react-step").forEach(s => {
    s.classList.remove("active","done");
  });
}

// â-â- I â-â-
function setupToggleMatrix() {
  document.querySelectorAll(".wf-toggle-cell").forEach(cell => {
    cell.addEventListener("click", () => {
      document.querySelectorAll(".wf-toggle-cell").forEach(c => { c.classList.remove("selected"); c.setAttribute("aria-pressed","false"); });
      cell.classList.add("selected");
      cell.setAttribute("aria-pressed","true");
    });
    cell.addEventListener("keydown", e => { if (e.key==="Enter"||e.key==="-") cell.click(); });
  });
  // Select first by default
  document.querySelector(".wf-toggle-cell")?.click();
}

// â-â- J â-â-
function setupSseModule() {
  document.getElementById("wfSseSimBtn")?.addEventListener("click", () => simulateSse(false));
  document.getElementById("wfSseToolBtn")?.addEventListener("click", () => simulateSse(true));
  document.getElementById("wfSseClearBtn")?.addEventListener("click", clearSse);
  document.getElementById("wfCopyLogBtn")?.addEventListener("click", () => {
    const log = document.getElementById("wfRawLog")?.textContent || "";
    navigator.clipboard.writeText(log).catch(()=>{});
  });
}

function clearSse() {
  WF.sse.frames = [];
  document.getElementById("wfSseTimeline").innerHTML = "";
  document.getElementById("wfRawLog").textContent = "";
}

async function simulateSse(toolCallMode) {
  clearSse();
  const timeline = document.getElementById("wfSseTimeline");
  const rawLog = document.getElementById("wfRawLog");

  async function addFrame(type, payload, delay=80) {
    await new Promise(r => setTimeout(r, delay));
    const frame = { type, ...payload };
    WF.sse.frames.push(frame);

    const div = document.createElement("div");
    div.className = `wf-sse-frame ${type}`;
    div.innerHTML = `<span class="wf-sse-type">${type}</span><span class="wf-sse-payload">${escapeHtmlWF(JSON.stringify(payload))}</span>`;
    timeline.appendChild(div);
    timeline.scrollTop = timeline.scrollHeight;

    rawLog.textContent += `data: ${JSON.stringify(frame)}\n\n`;
    rawLog.scrollTop = rawLog.scrollHeight;
  }

  if (toolCallMode) {
    // Simulate tool-call turn: no deltas, just TextBlockEndEvent fallback
    await addFrame("stage", { name:"tool_call", tool:"get_current_datetime" }, 300);
    await addFrame("delta", { delta:"The current time in IST is " }, 600);
    await addFrame("delta", { delta:"2026-12-08T15:40:06+05:30." }, 300);
    await addFrame("done",  { sources:[], chunks:[], latency_ms:1840, provider:"ollama", model:"qwen2.5:3b" }, 400);
  } else {
    // Normal streaming
    const tokens = "The RAG pipeline uses chunk_size=500 and chunk_overlap=100 as default parameters, configured in the .env file.".split("-");
    for (const tok of tokens) {
      await addFrame("delta", { delta: tok + " " }, 60);
    }
    await addFrame("done", {
      sources: ["local_rag_architecture.md"],
      chunks: [{ source:"local_rag_architecture.md", chunk_index:0, text:"chunk text-¦", distance:0.142 }],
      latency_ms: 1240, provider:"ollama", model:"qwen2.5:3b",
    }, 300);
  }
}

// â-â- K â-â-
function setupLiveModule() {
  const runBtn = document.getElementById("wfLiveRunBtn");
  const stopBtn = document.getElementById("wfLiveStopBtn");
  if (!runBtn) return;

  let abortCtrl = null;

  runBtn.addEventListener("click", async () => {
    const q = document.getElementById("wfLiveInput")?.value?.trim();
    if (!q) return;

    runBtn.disabled = true;
    stopBtn.disabled = false;
    abortCtrl = new AbortController();

    // Reset stages
    const stageIds = ["embed_q","retrieve","prompt","agent","stream","done"];
    stageIds.forEach(id => {
      const el = document.getElementById(`wfLiveStage-${id}`);
      if (el) { el.className = "wf-live-stage pending"; }
      const ms = document.getElementById(`wfLiveMs-${id}`);
      if (ms) ms.textContent = "-";
    });
    document.getElementById("wfLiveResponse").textContent = "-";
    document.getElementById("wfWaterfallCard").style.display = "none";

    const timings = {};
    const t0 = Date.now();

    function setStage(id, state, ms) {
      const el = document.getElementById(`wfLiveStage-${id}`);
      if (el) el.className = `wf-live-stage ${state}`;
      if (ms !== undefined) {
        const msEl = document.getElementById(`wfLiveMs-${id}`);
        if (msEl) msEl.textContent = ms + "ms";
        timings[id] = ms;
      }
    }

    setStage("embed_q", "running");
    setStage("retrieve", "running");
    setStage("prompt", "running");

    let rawText = "";
    let firstToken = true;
    const responseEl = document.getElementById("wfLiveResponse");

    try {
      const res = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortCtrl.signal,
        body: JSON.stringify({ question: q, use_rag: true, use_mcp: false, top_k: 3 }),
      });

      if (!res.ok) throw new Error("HTTP " + res.status);

      setStage("embed_q", "done", Date.now() - t0);
      setStage("retrieve", "done", Date.now() - t0);
      setStage("prompt", "done", Date.now() - t0);
      setStage("agent", "running");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          let frame;
          try { frame = JSON.parse(line.slice(6)); } catch { continue; }

          if (frame.type === "delta") {
            if (firstToken) {
              setStage("agent", "done", Date.now() - t0);
              setStage("stream", "running");
              firstToken = false;
            }
            rawText += frame.delta;
            responseEl.textContent = rawText;
          } else if (frame.type === "done") {
            setStage("stream", "done", Date.now() - t0);
            setStage("done", "done", frame.latency_ms);
            showWaterfall(timings, frame.latency_ms);
          } else if (frame.type === "error") {
            responseEl.textContent = "Error: " + frame.error;
          }
        }
      }
    } catch (e) {
      if (e.name !== "AbortError") {
        responseEl.textContent = "Network error: " + e.message;
        stageIds.forEach(id => setStage(id, "pending"));
      }
    } finally {
      runBtn.disabled = false;
      stopBtn.disabled = true;
      abortCtrl = null;
    }
  });

  stopBtn.addEventListener("click", () => {
    if (abortCtrl) { abortCtrl.abort(); abortCtrl = null; }
    runBtn.disabled = false;
    stopBtn.disabled = true;
  });
}

function showWaterfall(timings, totalMs) {
  const card = document.getElementById("wfWaterfallCard");
  const wf = document.getElementById("wfWaterfall");
  if (!card || !wf) return;
  card.style.display = "block";
  wf.innerHTML = "";

  const stages = [
    { label: "Setup + RAG", key: "embed_q" },
    { label: "Agent loop", key: "agent" },
    { label: "Streaming", key: "stream" },
    { label: "Total", key: null },
  ];

  stages.forEach(s => {
    const ms = s.key ? (timings[s.key] || 0) : totalMs;
    const pct = totalMs > 0 ? Math.min(100, ms / totalMs * 100) : 0;
    const row = document.createElement("div");
    row.className = "wf-waterfall-row";
    row.innerHTML = `
      <div class="wf-waterfall-label">${s.label}</div>
      <div class="wf-waterfall-bar-wrap"><div class="wf-waterfall-bar" style="width:${pct}%"></div></div>
      <div class="wf-waterfall-ms">${ms}ms</div>`;
    wf.appendChild(row);
  });
}

// â-â- Vector Space module HTML (needs canvas) â-â-
// We build it here rather than inline because we reference IDs
function buildModuleE_Extra() {
  // Already in the HTML via buildModuleE() but we need to wire the scatter canvas
  setTimeout(() => {
    const canvas = document.getElementById("wfScatterCanvas");
    if (!canvas) return;
    // Pan/zoom
    canvas.addEventListener("wheel", e => {
      e.preventDefault();
      WF.scatter.zoom = Math.max(0.5, Math.min(5, WF.scatter.zoom * (1 - e.deltaY * 0.001)));
      renderScatter();
    }, { passive: false });
    canvas.addEventListener("mousedown", e => { WF.scatter.dragging = true; WF.scatter.lastX = e.clientX; WF.scatter.lastY = e.clientY; });
    canvas.addEventListener("mousemove", e => {
      if (!WF.scatter.dragging) return;
      WF.scatter.panX += e.clientX - WF.scatter.lastX;
      WF.scatter.panY += e.clientY - WF.scatter.lastY;
      WF.scatter.lastX = e.clientX; WF.scatter.lastY = e.clientY;
      renderScatter();
    });
    canvas.addEventListener("mouseup", () => { WF.scatter.dragging = false; });
  }, 200);
}

// ===========================================================
// 8. Tooltips
// ===========================================================
function attachTooltips() {
  const tip = document.createElement("div");
  tip.className = "wf-tooltip";
  tip.style.display = "none";
  document.body.appendChild(tip);

  document.addEventListener("mouseover", e => {
    const target = e.target.closest("[data-wf-tip]");
    if (!target) return;
    const key = target.getAttribute("data-wf-tip");
    const text = TIPS[key];
    if (!text) return;
    tip.textContent = text;
    tip.style.display = "block";
  });
  document.addEventListener("mousemove", e => {
    if (tip.style.display === "none") return;
    tip.style.left = (e.clientX + 12) + "px";
    tip.style.top = (e.clientY - 30) + "px";
  });
  document.addEventListener("mouseout", e => {
    if (!e.target.closest("[data-wf-tip]")) return;
    tip.style.display = "none";
  });
}

// ===========================================================
// 9. Helpers
// ===========================================================
function escapeHtmlWF(str) {
  if (typeof str !== "string") return String(str);
  return str.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

// ===========================================================
// 10. Debug Log System (Fix #11)
// ===========================================================
const WF_LOGS = [];

function wfLog(level, msg) {
  const ts = new Date().toISOString().slice(11, 23);
  const entry = { ts, level, msg };
  WF_LOGS.push(entry);
  if (WF_LOGS.length > 500) WF_LOGS.shift();
  // Update live log panel if open
  const logBody = document.getElementById("wfLogBody");
  if (logBody) {
    const line = document.createElement("div");
    line.className = `wf-log-line wf-log-${level}`;
    line.textContent = `[${ts}] ${level.toUpperCase()} ${msg}`;
    logBody.appendChild(line);
    logBody.scrollTop = logBody.scrollHeight;
  }
}

function buildLogDrawer() {
  const drawer = document.createElement("div");
  drawer.id = "wfLogDrawer";
  drawer.className = "wf-log-drawer";
  drawer.hidden = true;
  drawer.innerHTML = `
    <div class="wf-log-header">
      <span class="wf-log-title">ð> Debug Logs</span>
      <div style="display:flex;gap:6px">
        <button class="wf-ctrl-btn" id="wfLogClearBtn" style="padding:3px 8px;font-size:11px">Clear</button>
        <button class="wf-ctrl-btn" id="wfLogCopyBtn" style="padding:3px 8px;font-size:11px">Copy</button>
        <button class="wf-ctrl-btn" id="wfLogCloseBtn" style="padding:3px 8px;font-size:11px">âx</button>
      </div>
    </div>
    <div class="wf-log-body" id="wfLogBody"></div>
  `;
  document.body.appendChild(drawer);

  document.getElementById("wfLogClearBtn").addEventListener("click", () => {
    WF_LOGS.length = 0;
    document.getElementById("wfLogBody").innerHTML = "";
  });
  document.getElementById("wfLogCopyBtn").addEventListener("click", () => {
    const text = WF_LOGS.map(e => `[${e.ts}] ${e.level.toUpperCase()} ${e.msg}`).join("\n");
    navigator.clipboard.writeText(text).catch(() => {});
  });
  document.getElementById("wfLogCloseBtn").addEventListener("click", () => {
    drawer.hidden = true;
  });

  // Repopulate with existing logs
  const logBody = document.getElementById("wfLogBody");
  WF_LOGS.forEach(e => {
    const line = document.createElement("div");
    line.className = `wf-log-line wf-log-${e.level}`;
    line.textContent = `[${e.ts}] ${e.level.toUpperCase()} ${e.msg}`;
    logBody.appendChild(line);
  });
  logBody.scrollTop = logBody.scrollHeight;
}

function addLogToggleBtn() {
  // Add "Logs" button to the workflow topbar
  const controls = document.querySelector(".wf-topbar-controls");
  if (!controls) return;
  const btn = document.createElement("button");
  btn.className = "wf-ctrl-btn";
  btn.id = "wfLogsBtn";
  btn.title = "Debug logs";
  btn.innerHTML = "ð> Logs";
  btn.addEventListener("click", () => {
    const drawer = document.getElementById("wfLogDrawer");
    if (!drawer) { buildLogDrawer(); document.getElementById("wfLogDrawer").hidden = false; return; }
    drawer.hidden = !drawer.hidden;
    if (!drawer.hidden) {
      const logBody = document.getElementById("wfLogBody");
      logBody.innerHTML = "";
      WF_LOGS.forEach(e => {
        const line = document.createElement("div");
        line.className = `wf-log-line wf-log-${e.level}`;
        line.textContent = `[${e.ts}] ${e.level.toUpperCase()} ${e.msg}`;
        logBody.appendChild(line);
      });
      logBody.scrollTop = logBody.scrollHeight;
    }
  });
  controls.appendChild(btn);
}

// ===========================================================
// 11. Drag-resize nav panel (Fix #1)
// ===========================================================
function setupDragResize() {
  const handle = document.getElementById("wfResizeHandle");
  const nav = document.getElementById("wfNav");
  const overlay = document.getElementById("workflowOverlay");
  if (!handle || !nav || !overlay) return;

  let dragging = false;
  handle.addEventListener("mousedown", e => {
    dragging = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    e.preventDefault();
  });
  document.addEventListener("mousemove", e => {
    if (!dragging) return;
    const rect = overlay.getBoundingClientRect();
    const newW = Math.max(140, Math.min(400, e.clientX - rect.left));
    nav.style.width = newW + "px";
  });
  document.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  });
}

// Vector Space module also needs its HTML container for the scatter canvas
// Add it inline since buildModuleE only has the matrix canvas
function buildModuleE() {
  return moduleShell("vector", "E", "Vector Space Explorer",
    `A <span data-wf-tip="pca">2D projection</span> of chunk embeddings, coloured by source file. Points that are close together have similar meaning. <span data-wf-tip="l2-distance">L2 distance</span> determines retrieval order.`,
    `<div class="wf-card">
      <div class="wf-card-title">Scatter plot (scroll to zoom, drag to pan)</div>
      <div class="wf-scatter-wrap">
        <canvas id="wfScatterCanvas" height="400" style="width:100%;display:block"></canvas>
      </div>
    </div>
    <div class="wf-card">
      <div class="wf-card-title">Legend - click to filter</div>
      <div class="wf-legend-wrap" id="wfScatterLegend"></div>
    </div>`,
    `Projection computed server-side via <code>/api/workflow/projection</code> (PCA on sampled embeddings). Rendered on <code>&lt;canvas&gt;</code> for performance.`
  );
}

// Global entry points for non-module script loading
window._wfInit = initWorkflow;
window._wfOpen = openWorkflow;
window._wfClose = closeWorkflow;
