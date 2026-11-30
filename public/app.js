const state = { workspace: null, view: "overview", search: "", status: "all", sortKey: "updatedAt", sortDirection: "desc", selected: null, notice: "" };
const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
}

function formatDuration(seconds) {
  const value = Number(seconds ?? 0);
  return value < 60 ? `${value}s` : `${Math.floor(value / 60)}m ${value % 60}s`;
}

function formatBytes(bytes) {
  const value = Number(bytes ?? 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function timeAgo(value) {
  if (!value) return "-";
  const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}

function statusBadge(status) { return `<span class="status ${escapeHtml(status)}">${escapeHtml(status)}</span>`; }
function riskBadge(risk) { return `<span class="risk ${escapeHtml(risk?.level ?? "low")}">${escapeHtml(risk?.score ?? 0)} · ${escapeHtml(risk?.level ?? "low")}</span>`; }

const viewDefinitions = {
  pipelines: { label: "Pipelines", key: "pipelines", columns: ["provider", "project", "branch", "status", "risk", "durationSec", "startedAt"] },
  schedules: { label: "Schedules", key: "schedules", columns: ["provider", "project", "description", "ref", "cron", "active", "nextRunAt", "lastPipelineStatus"] },
  projects: { label: "Projects", key: "projects", columns: ["provider", "name", "namespace", "defaultBranch", "visibility", "lastActivityAt"] },
  branches: { label: "Branches", key: "branches", columns: ["provider", "project", "name", "commit", "pipelineStatus", "updatedAt"] },
  jobs: { label: "Jobs", key: "jobs", columns: ["provider", "project", "name", "stage", "status", "durationSec", "runner", "startedAt"] },
  artifacts: { label: "Artifacts", key: "artifacts", columns: ["provider", "project", "job", "filename", "sizeBytes", "expireAt"] }
};

const columnLabels = { provider: "Provider", project: "Project", branch: "Branch", status: "Status", risk: "Risk", durationSec: "Duration", startedAt: "Updated", description: "Description", ref: "Ref", cron: "Cron", active: "Active", nextRunAt: "Next run", lastPipelineStatus: "Last pipeline", name: "Name", namespace: "Namespace", defaultBranch: "Default branch", visibility: "Visibility", commit: "Commit", pipelineStatus: "Pipeline", updatedAt: "Updated", stage: "Stage", runner: "Runner", job: "Job", filename: "File", sizeBytes: "Size", expireAt: "Expires" };

function currentRows() {
  if (!state.workspace) return [];
  const definition = viewDefinitions[state.view];
  const rows = definition ? state.workspace[definition.key] : state.workspace.dashboard.pipelines;
  const query = state.search.trim().toLowerCase();
  return [...rows].filter((row) => {
    const text = Object.values(row).join(" ").toLowerCase();
    const statusMatch = state.status === "all" || row.status === state.status || row.pipelineStatus === state.status || String(row.active) === state.status;
    return statusMatch && (!query || text.includes(query));
  }).sort((a, b) => {
    const left = a[state.sortKey] ?? "";
    const right = b[state.sortKey] ?? "";
    const comparison = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
    return state.sortDirection === "asc" ? comparison : -comparison;
  });
}

function renderMetrics(metrics) {
  $("success-rate").textContent = `${metrics.successRate}%`;
  $("active-count").textContent = metrics.active;
  $("risk-count").textContent = metrics.riskAlerts;
  $("median-cycle").textContent = formatDuration(metrics.medianDurationSec);
  $("nav-alert-count").textContent = metrics.riskAlerts;
  $("active-progress").style.width = `${Math.min(100, Math.max(18, metrics.active * 23))}%`;
  $("risk-progress").style.width = `${Math.min(100, Math.max(10, metrics.riskAlerts * 22))}%`;
}

function renderCell(row, key) {
  if (key === "provider") return `<span class="provider-badge ${escapeHtml(row.provider ?? "demo")}">${escapeHtml(row.providerLabel ?? row.provider ?? "Demo")}</span>`;
  if (key === "project") return `<strong>${escapeHtml(row.project ?? row.name)}</strong>`;
  if (key === "status" || key === "pipelineStatus" || key === "lastPipelineStatus") return statusBadge(row[key]);
  if (key === "risk") return riskBadge(row.risk);
  if (key === "durationSec") return formatDuration(row[key]);
  if (["startedAt", "updatedAt", "lastActivityAt", "nextRunAt", "expireAt"].includes(key)) return formatDate(row[key]);
  if (key === "active") return row.active ? `<span class="status success">active</span>` : `<span class="status canceled">paused</span>`;
  if (key === "sizeBytes") return formatBytes(row[key]);
  if (key === "filename" && row.downloadUrl && row.downloadUrl !== "#") return `<a class="text-link" href="${escapeHtml(row.downloadUrl)}">${escapeHtml(row[key])}</a>`;
  return escapeHtml(row[key] ?? "-");
}

function renderTable() {
  const definition = viewDefinitions[state.view] ?? viewDefinitions.pipelines;
  const rows = currentRows();
  $("table-title").textContent = definition.label;
  $("table-subtitle").textContent = `${rows.length} visible of ${state.workspace[definition.key].length} total`;
  $("table-head").innerHTML = definition.columns.map((key) => `<th><button class="sort-button" data-sort="${key}">${columnLabels[key]} ${state.sortKey === key ? (state.sortDirection === "asc" ? "↑" : "↓") : "↕"}</button></th>`).join("") + "<th>Actions</th>";
  $("table-rows").innerHTML = rows.length ? rows.map((row) => {
    const action = state.view === "pipelines" ? `<button class="row-action" data-action="retry">Retry</button><button class="row-action muted" data-action="cancel">Cancel</button>` : state.view === "schedules" ? `<button class="row-action" data-action="play">Run now</button>` : "";
    return `<tr data-row-id="${escapeHtml(row.id)}">${definition.columns.map((key) => `<td>${renderCell(row, key)}</td>`).join("")}<td class="actions">${action}</td></tr>`;
  }).join("") : `<tr><td colspan="${definition.columns.length + 1}">No ${definition.label.toLowerCase()} match this view.</td></tr>`;
  $("table-count").textContent = `Showing ${rows.length} of ${state.workspace[definition.key].length}`;
  $("status-filter").innerHTML = `<option value="all">All statuses</option>${[...new Set(state.workspace[definition.key].flatMap((row) => [row.status, row.pipelineStatus].filter(Boolean)))].map((status) => `<option value="${escapeHtml(status)}">${escapeHtml(status)}</option>`).join("")}`;
  $("status-filter").value = state.status;
}

function renderDetails() {
  const row = state.workspace?.dashboard?.pipelines.find((item) => item.id === state.selected);
  if (!row) {
    $("detail-subtitle").textContent = "Select a pipeline to inspect its signal.";
    $("detail-content").innerHTML = `<div class="empty-trace"><div class="trace-orb">◈</div><p>Risk is not a black box.</p><span>Choose a pipeline to see the factors behind its recommendation.</span></div>`;
    return;
  }
  $("detail-subtitle").textContent = `${row.project} · ${row.branch}`;
  $("detail-content").innerHTML = `<div class="trace-detail"><div class="trace-title">${row.risk.score} / 100 · ${escapeHtml(row.risk.level)} risk</div>${row.risk.reasons.length ? row.risk.reasons.map((reason) => `<div class="trace-line"><span class="trace-bullet"></span><div><b>${escapeHtml(reason)}</b><small>Contributes to the delivery score</small></div></div>`).join("") : `<div class="trace-line"><span class="trace-bullet"></span><div><b>No elevated signals detected</b><small>Baseline controls are sufficient for this change</small></div></div>`}<div class="recommendation"><b>Recommendation</b><br />${escapeHtml(row.risk.recommendation)}</div></div>`;
}

function renderClusters() {
  const clusters = state.workspace.dashboard.failureClusters;
  $("failure-clusters").innerHTML = clusters.length ? clusters.map((cluster) => `<div class="cluster"><span class="cluster-icon">!</span><span><b>${escapeHtml(cluster.signature)}</b><small>${escapeHtml(cluster.projects.join(", "))}</small></span><span class="cluster-count">${cluster.count}x</span></div>`).join("") : `<p class="metric-note">No repeated failures detected.</p>`;
}

function render() {
  if (!state.workspace) return;
  renderMetrics(state.workspace.dashboard.metrics);
  renderTable();
  renderDetails();
  renderClusters();
  document.querySelectorAll("[data-view]").forEach((item) => item.classList.toggle("active", item.dataset.view === state.view));
  $("notice").textContent = state.notice;
}

async function loadWorkspace() {
  const response = await fetch("/api/workspace");
  if (!response.ok) throw new Error((await response.json()).error ?? "Unable to load workspace");
  state.workspace = await response.json();
  render();
}

async function performAction(row, action) {
  const isSchedule = state.view === "schedules";
  const endpoint = isSchedule ? `/api/schedules/${encodeURIComponent(row.scheduleId ?? row.id)}/${action === "play" ? "play" : "take-ownership"}` : `/api/pipelines/${encodeURIComponent(row.pipelineId ?? row.id)}/${action}`;
  const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: row.provider, projectId: row.projectId, pipelineId: row.pipelineId, scheduleId: row.scheduleId, ref: row.ref }) });
  const result = await response.json();
  state.notice = response.ok ? "Action submitted to GitLab." : result.error ?? "Action unavailable in demo mode.";
  render();
  if (response.ok) await loadWorkspace();
}

document.addEventListener("click", async (event) => {
  const view = event.target.closest("[data-view]");
  if (view) { state.view = view.dataset.view; state.search = ""; state.status = "all"; state.sortKey = "updatedAt"; render(); return; }
  const sort = event.target.closest("[data-sort]");
  if (sort) { state.sortDirection = state.sortKey === sort.dataset.sort && state.sortDirection === "asc" ? "desc" : "asc"; state.sortKey = sort.dataset.sort; renderTable(); return; }
  const row = event.target.closest("[data-row-id]");
  if (!row) return;
  const item = [...(state.workspace[viewDefinitions[state.view]?.key ?? "pipelines"] ?? [])].find((entry) => entry.id === row.dataset.rowId);
  if (!item) return;
  const action = event.target.closest("[data-action]");
  if (action) { event.stopPropagation(); await performAction(item, action.dataset.action); return; }
  if (state.view === "pipelines") { state.selected = item.id; renderDetails(); }
});

$("status-filter").addEventListener("change", (event) => { state.status = event.target.value; renderTable(); });
$("search").addEventListener("input", (event) => { state.search = event.target.value; renderTable(); });
$("refresh").addEventListener("click", () => loadWorkspace().catch((error) => { state.notice = error.message; render(); }));
$("simulate-event").addEventListener("click", async () => { const button = $("simulate-event"); button.disabled = true; button.textContent = "Publishing…"; await fetch("/api/simulate", { method: "POST" }); await loadWorkspace(); button.disabled = false; button.textContent = "+ Simulate event"; });

loadWorkspace().catch((error) => { $("notice").textContent = error.message; });
