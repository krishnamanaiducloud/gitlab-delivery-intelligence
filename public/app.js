const state = { dashboard: null, selected: null, status: "all", search: "" };
const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
}

function formatDuration(seconds) {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function timeAgo(value) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  return `${Math.floor(seconds / 60)}m ago`;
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

function filteredPipelines() {
  return state.dashboard.pipelines.filter((pipeline) => {
    const matchesStatus = state.status === "all" || pipeline.status === state.status;
    const query = state.search.trim().toLowerCase();
    const matchesSearch = !query || `${pipeline.project} ${pipeline.branch}`.toLowerCase().includes(query);
    return matchesStatus && matchesSearch;
  });
}

function renderPipelines() {
  const rows = filteredPipelines().map((pipeline) => `
    <tr data-pipeline-id="${escapeHtml(pipeline.id)}" class="${state.selected === pipeline.id ? "selected" : ""}">
      <td>${escapeHtml(pipeline.project)}<span class="branch">${escapeHtml(pipeline.branch)} · ${escapeHtml(pipeline.commit)}</span></td>
      <td><span class="status ${pipeline.status}">${pipeline.status}</span></td>
      <td><span class="risk ${pipeline.risk.level}">${pipeline.risk.score} · ${pipeline.risk.level}</span></td>
      <td class="mono">${formatDuration(pipeline.durationSec)}</td>
      <td class="mono">${pipeline.changedFiles} files</td>
      <td class="mono">${timeAgo(pipeline.startedAt)}</td>
    </tr>`).join("");
  $("pipeline-rows").innerHTML = rows || `<tr><td colspan="6">No pipelines match this view.</td></tr>`;
  $("pipeline-count").textContent = `Showing ${filteredPipelines().length} of ${state.dashboard.pipelines.length} pipelines`;
  document.querySelectorAll("[data-pipeline-id]").forEach((row) => row.addEventListener("click", () => selectPipeline(row.dataset.pipelineId)));
}

function selectPipeline(id) {
  state.selected = id;
  const pipeline = state.dashboard.pipelines.find((item) => item.id === id);
  if (!pipeline) return;
  $("trace-subtitle").textContent = `${pipeline.project} · ${pipeline.branch}`;
  $("decision-trace").innerHTML = `<div class="trace-detail">
    <div class="trace-title">${escapeHtml(pipeline.risk.score)} / 100 · ${escapeHtml(pipeline.risk.level)} risk</div>
    ${pipeline.risk.reasons.length ? pipeline.risk.reasons.map((reason) => `<div class="trace-line"><span class="trace-bullet"></span><div><b>${escapeHtml(reason)}</b><small>Contributes to the delivery score</small></div></div>`).join("") : `<div class="trace-line"><span class="trace-bullet"></span><div><b>No elevated signals detected</b><small>Baseline controls are sufficient for this change</small></div></div>`}
    <div class="recommendation"><b>Recommendation</b><br />${escapeHtml(pipeline.risk.recommendation)}</div>
  </div>`;
  renderPipelines();
}

function renderClusters(clusters) {
  $("failure-clusters").innerHTML = clusters.length ? clusters.map((cluster) => `<div class="cluster"><span class="cluster-icon">⌁</span><span><b>${escapeHtml(cluster.signature)}</b><small>${escapeHtml(cluster.projects.join(", "))}</small></span><span class="cluster-count">${cluster.count}×</span></div>`).join("") : `<p class="metric-note">No repeated failures detected.</p>`;
}

function render() {
  renderMetrics(state.dashboard.metrics);
  renderPipelines();
  renderClusters(state.dashboard.failureClusters);
  if (state.selected) selectPipeline(state.selected);
}

async function loadDashboard() {
  const response = await fetch("/api/dashboard");
  state.dashboard = await response.json();
  render();
}

$("status-filter").addEventListener("change", (event) => { state.status = event.target.value; renderPipelines(); });
$("search").addEventListener("input", (event) => { state.search = event.target.value; renderPipelines(); });
$("refresh").addEventListener("click", loadDashboard);
$("simulate-event").addEventListener("click", async () => {
  const button = $("simulate-event");
  button.disabled = true;
  button.textContent = "Publishing event…";
  await fetch("/api/simulate", { method: "POST" });
  await loadDashboard();
  button.disabled = false;
  button.textContent = "＋ Simulate event";
});

loadDashboard().catch(() => {
  $("pipeline-rows").innerHTML = `<tr><td colspan="6">Unable to reach the decision service.</td></tr>`;
});
