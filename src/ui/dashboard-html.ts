/**
 * Self-contained HTML/CSS/JS dashboard for managing Gemini Pipeline Chrome profiles.
 * Zero external CDN dependencies — works completely offline.
 */
export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Gemini Pipeline — Chrome Profiles</title>
  <style>
    :root {
      --bg: #0f1117;
      --surface: #171a23;
      --surface-hover: #1e222e;
      --border: #2a2f3d;
      --text: #e8ecf4;
      --muted: #8f98ad;
      --accent: #638cff;
      --accent-hover: #4e78f5;
      --success: #22c55e;
      --success-bg: rgba(34, 197, 94, 0.14);
      --danger: #ef4444;
      --danger-bg: rgba(239, 68, 68, 0.14);
      --warn: #f59e0b;
      --warn-bg: rgba(245, 158, 11, 0.14);
      --radius: 12px;
      --shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      background: radial-gradient(circle at top right, #19213a 0%, var(--bg) 45%);
      color: var(--text);
      min-height: 100vh;
      line-height: 1.5;
      padding: 32px 20px 64px;
    }

    .container {
      max-width: 980px;
      margin: 0 auto;
    }

    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 28px;
    }

    .brand h1 {
      font-size: 1.65rem;
      font-weight: 700;
      letter-spacing: -0.02em;
    }

    .brand p {
      color: var(--muted);
      font-size: 0.92rem;
      margin-top: 2px;
    }

    .header-actions {
      display: flex;
      gap: 10px;
      align-items: center;
    }

    button {
      font: inherit;
      font-size: 0.88rem;
      font-weight: 600;
      padding: 8px 14px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }

    button:hover:not(:disabled) {
      background: var(--surface-hover);
      border-color: #3a4155;
    }

    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }

    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }

    .btn-danger {
      color: #fca5a5;
      border-color: rgba(239, 68, 68, 0.35);
      background: rgba(239, 68, 68, 0.08);
    }

    .btn-danger:hover:not(:disabled) {
      background: rgba(239, 68, 68, 0.18);
      border-color: rgba(239, 68, 68, 0.55);
    }

    .btn-sm {
      padding: 6px 11px;
      font-size: 0.82rem;
    }

    .summary-bar {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
      margin-bottom: 24px;
    }

    .stat-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
    }

    .stat-card .label {
      color: var(--muted);
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    .stat-card .value {
      font-size: 1.4rem;
      font-weight: 700;
      margin-top: 2px;
    }

    .profile-list {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .profile-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      transition: border-color 0.15s ease;
    }

    .profile-card:hover {
      border-color: #394054;
    }

    .profile-card.disabled {
      opacity: 0.68;
    }

    .card-top {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }

    .profile-title {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .profile-name {
      font-size: 1.15rem;
      font-weight: 700;
    }

    .profile-label {
      color: var(--muted);
      font-size: 0.9rem;
      margin-top: 2px;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 0.74rem;
      font-weight: 600;
      letter-spacing: 0.01em;
    }

    .badge-ok {
      background: var(--success-bg);
      color: #86efac;
    }

    .badge-danger {
      background: var(--danger-bg);
      color: #fca5a5;
    }

    .badge-muted {
      background: rgba(143, 152, 173, 0.14);
      color: var(--muted);
    }

    .badge-accent {
      background: rgba(99, 140, 255, 0.16);
      color: #a9c1ff;
    }

    .meta-row {
      display: flex;
      flex-wrap: wrap;
      gap: 16px;
      font-size: 0.83rem;
      color: var(--muted);
    }

    .meta-row code {
      background: rgba(255, 255, 255, 0.06);
      padding: 1px 6px;
      border-radius: 5px;
      color: var(--text);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.8rem;
      word-break: break-all;
    }

    .card-bottom {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-top: 12px;
      border-top: 1px solid rgba(42, 47, 61, 0.75);
    }

    .quotas {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }

    .toggle-wrap {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 0.82rem;
      color: var(--muted);
      cursor: pointer;
      user-select: none;
    }

    .toggle-wrap input {
      accent-color: var(--accent);
      width: 15px;
      height: 15px;
      cursor: pointer;
    }

    .empty-state {
      text-align: center;
      padding: 48px 20px;
      background: var(--surface);
      border: 1px dashed var(--border);
      border-radius: var(--radius);
      color: var(--muted);
    }

    /* Modals */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(7, 9, 14, 0.72);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 100;
    }

    .modal-backdrop.open {
      display: flex;
    }

    .modal {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: var(--shadow);
      width: 100%;
      max-width: 440px;
      padding: 22px;
    }

    .modal h2 {
      font-size: 1.2rem;
      margin-bottom: 6px;
    }

    .modal p.subtitle {
      color: var(--muted);
      font-size: 0.86rem;
      margin-bottom: 18px;
    }

    .field {
      margin-bottom: 14px;
    }

    .field label {
      display: block;
      font-size: 0.82rem;
      font-weight: 600;
      margin-bottom: 5px;
      color: #c7d0e3;
    }

    .field input {
      width: 100%;
      padding: 9px 11px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font: inherit;
      font-size: 0.92rem;
    }

    .field input:focus {
      outline: none;
      border-color: var(--accent);
    }

    .field input:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .field .hint {
      font-size: 0.76rem;
      color: var(--muted);
      margin-top: 4px;
    }

    .modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      margin-top: 18px;
    }

    /* Toast */
    .toast-container {
      position: fixed;
      bottom: 22px;
      right: 22px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      z-index: 200;
    }

    .toast {
      background: #1f2535;
      border: 1px solid var(--border);
      color: var(--text);
      padding: 11px 16px;
      border-radius: 10px;
      box-shadow: var(--shadow);
      font-size: 0.88rem;
      max-width: 360px;
    }

    .toast.success { border-left: 3px solid var(--success); }
    .toast.error { border-left: 3px solid var(--danger); }

    @media (max-width: 600px) {
      body { padding: 18px 12px 48px; }
      .card-bottom { flex-direction: column; align-items: flex-start; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <h1>Gemini Pipeline</h1>
        <p>Manage signed-in Chrome profiles for automatic quota failover across Gemini Web &amp; AI Studio.</p>
      </div>
      <div class="header-actions">
        <button id="refreshBtn" type="button">Refresh</button>
        <button id="addBtn" class="btn-primary" type="button">+ Add Profile</button>
      </div>
    </header>

    <section class="summary-bar" aria-label="Summary">
      <div class="stat-card">
        <div class="label">Saved Profiles</div>
        <div class="value" id="statTotal">-</div>
      </div>
      <div class="stat-card">
        <div class="label">Enabled</div>
        <div class="value" id="statEnabled">-</div>
      </div>
      <div class="stat-card">
        <div class="label">Chrome Windows Running</div>
        <div class="value" id="statRunning">-</div>
      </div>
    </section>

    <main id="profileList" class="profile-list">
      <div class="empty-state">Loading saved profiles...</div>
    </main>
  </div>

  <!-- Add Profile Modal -->
  <div id="addModal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="addModalTitle">
    <div class="modal">
      <h2 id="addModalTitle">Add Chrome Profile</h2>
      <p class="subtitle">Creates an isolated Chrome profile directory and assigns a free CDP port automatically.</p>
      <form id="addForm">
        <div class="field">
          <label for="addName">Profile Name</label>
          <input id="addName" type="text" placeholder="e.g. work, personal, alt2" required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,31}" />
          <div class="hint">1–32 letters, numbers, hyphens, or underscores.</div>
        </div>
        <div class="field">
          <label for="addLabel">Label (optional)</label>
          <input id="addLabel" type="text" placeholder="e.g. Work Google Account" />
        </div>
        <div class="field">
          <label for="addPort">CDP Port (optional)</label>
          <input id="addPort" type="number" min="1" max="65535" placeholder="Auto-assigned (e.g. 9334)" />
        </div>
        <div class="modal-actions">
          <button type="button" data-close="addModal">Cancel</button>
          <button type="submit" class="btn-primary">Add Profile</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Rename / Edit Profile Modal -->
  <div id="renameModal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="renameModalTitle">
    <div class="modal">
      <h2 id="renameModalTitle">Rename / Edit Profile</h2>
      <p class="subtitle">The Chrome profile directory stays intact so your signed-in session is preserved.</p>
      <form id="renameForm">
        <input id="renameOldName" type="hidden" />
        <div class="field">
          <label for="renameNewName">Profile Name</label>
          <input id="renameNewName" type="text" required pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,31}" />
          <div class="hint" id="renameNameHint"></div>
        </div>
        <div class="field">
          <label for="renameLabel">Label (optional)</label>
          <input id="renameLabel" type="text" placeholder="e.g. Work Google Account" />
        </div>
        <div class="modal-actions">
          <button type="button" data-close="renameModal">Cancel</button>
          <button type="submit" class="btn-primary">Save Changes</button>
        </div>
      </form>
    </div>
  </div>

  <div id="toastContainer" class="toast-container" aria-live="polite"></div>

  <script>
    const state = { profiles: [] };

    function escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function showToast(message, type = 'success') {
      const container = document.getElementById('toastContainer');
      const el = document.createElement('div');
      el.className = 'toast ' + type;
      el.textContent = message;
      container.appendChild(el);
      setTimeout(() => el.remove(), 4200);
    }

    function openModal(id) {
      document.getElementById(id).classList.add('open');
    }

    function closeModal(id) {
      document.getElementById(id).classList.remove('open');
    }

    async function api(url, options) {
      const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ('Request failed (' + res.status + ')'));
      }
      return data;
    }

    function render() {
      const profiles = state.profiles;
      document.getElementById('statTotal').textContent = String(profiles.length);
      document.getElementById('statEnabled').textContent = String(profiles.filter((p) => p.enabled).length);
      document.getElementById('statRunning').textContent = String(profiles.filter((p) => p.cdpRunning).length);

      const list = document.getElementById('profileList');
      if (profiles.length === 0) {
        list.innerHTML = '<div class="empty-state">No profiles found. Click "+ Add Profile" to create one.</div>';
        return;
      }

      list.innerHTML = profiles.map((p) => {
        const isDefault = p.name === 'default';
        const gExhausted = p.quotas && p.quotas.gemini && p.quotas.gemini.inCooldown;
        const aExhausted = p.quotas && p.quotas.aistudio && p.quotas.aistudio.inCooldown;
        const cdpBadge = p.cdpRunning
          ? '<span class="badge badge-ok">● Running</span>'
          : '<span class="badge badge-muted">○ Idle</span>';
        const defaultBadge = isDefault ? '<span class="badge badge-accent">Default</span>' : '';
        const geminiBadge = gExhausted
          ? '<span class="badge badge-danger">Gemini: Exhausted</span>'
          : '<span class="badge badge-ok">Gemini: Available</span>';
        const aiStudioBadge = aExhausted
          ? '<span class="badge badge-danger">AI Studio: Exhausted</span>'
          : '<span class="badge badge-ok">AI Studio: Available</span>';

        return \`
          <article class="profile-card \${p.enabled ? '' : 'disabled'}">
            <div class="card-top">
              <div>
                <div class="profile-title">
                  <span class="profile-name">\${escapeHtml(p.name)}</span>
                  \${defaultBadge}
                  \${cdpBadge}
                </div>
                \${p.label ? '<div class="profile-label">' + escapeHtml(p.label) + '</div>' : ''}
              </div>
              <label class="toggle-wrap" title="Include this profile in automatic quota failover">
                <input type="checkbox" data-toggle="\${escapeHtml(p.name)}" \${p.enabled ? 'checked' : ''} />
                \${p.enabled ? 'Enabled' : 'Disabled'}
              </label>
            </div>
            <div class="meta-row">
              <span>Port: <code>\${escapeHtml(p.port)}</code></span>
              <span>Dir: <code>\${escapeHtml(p.userDataDir)}</code></span>
            </div>
            <div class="card-bottom">
              <div class="quotas">
                \${geminiBadge}
                \${aiStudioBadge}
              </div>
              <div class="actions">
                <button type="button" class="btn-sm" data-launch="\${escapeHtml(p.name)}">Launch Chrome</button>
                <button type="button" class="btn-sm" data-rename="\${escapeHtml(p.name)}">\${isDefault ? 'Edit Label' : 'Rename'}</button>
                <button type="button" class="btn-sm btn-danger" data-delete="\${escapeHtml(p.name)}" \${isDefault ? 'disabled title="Cannot delete default profile"' : ''}>Delete</button>
              </div>
            </div>
          </article>
        \`;
      }).join('');
    }

    async function loadProfiles() {
      try {
        const data = await api('/api/profiles');
        state.profiles = data.profiles || [];
        render();
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    document.getElementById('refreshBtn').addEventListener('click', loadProfiles);

    document.getElementById('addBtn').addEventListener('click', () => {
      document.getElementById('addForm').reset();
      openModal('addModal');
      setTimeout(() => document.getElementById('addName').focus(), 40);
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close')));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.remove('open');
      });
    });

    document.getElementById('addForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('addName').value.trim();
      const label = document.getElementById('addLabel').value.trim();
      const rawPort = document.getElementById('addPort').value.trim();
      const payload = { name };
      if (label) payload.label = label;
      if (rawPort) payload.port = Number(rawPort);

      try {
        await api('/api/profiles', { method: 'POST', body: JSON.stringify(payload) });
        closeModal('addModal');
        showToast('Added profile "' + name + '"');
        await loadProfiles();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('renameForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const oldName = document.getElementById('renameOldName').value;
      const newName = document.getElementById('renameNewName').value.trim();
      const label = document.getElementById('renameLabel').value.trim();
      const payload = { label };
      if (oldName !== 'default' && newName && newName !== oldName) {
        payload.newName = newName;
      }

      try {
        await api('/api/profiles/' + encodeURIComponent(oldName), {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        closeModal('renameModal');
        showToast('Updated profile "' + (payload.newName || oldName) + '"');
        await loadProfiles();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('profileList').addEventListener('click', async (e) => {
      const target = e.target.closest('button');
      if (!target) return;

      const launchName = target.getAttribute('data-launch');
      if (launchName) {
        target.disabled = true;
        try {
          const res = await api('/api/profiles/' + encodeURIComponent(launchName) + '/launch', { method: 'POST' });
          showToast(res.alreadyRunning ? 'Chrome already running for "' + launchName + '"' : 'Launched Chrome for "' + launchName + '"');
          await loadProfiles();
        } catch (err) {
          showToast(err.message, 'error');
        } finally {
          target.disabled = false;
        }
        return;
      }

      const renameName = target.getAttribute('data-rename');
      if (renameName) {
        const p = state.profiles.find((x) => x.name === renameName);
        if (!p) return;
        const isDefault = p.name === 'default';
        document.getElementById('renameOldName').value = p.name;
        const newNameInput = document.getElementById('renameNewName');
        newNameInput.value = p.name;
        newNameInput.disabled = isDefault;
        document.getElementById('renameNameHint').textContent = isDefault
          ? 'The default profile name is locked, but you can edit its label.'
          : '1–32 letters, numbers, hyphens, or underscores.';
        document.getElementById('renameLabel').value = p.label || '';
        openModal('renameModal');
        setTimeout(() => (isDefault ? document.getElementById('renameLabel') : newNameInput).focus(), 40);
        return;
      }

      const deleteName = target.getAttribute('data-delete');
      if (deleteName) {
        if (!confirm('Delete profile "' + deleteName + '" from profiles.json?\\n\\n(Its Chrome folder on disk will be kept safe.)')) {
          return;
        }
        try {
          await api('/api/profiles/' + encodeURIComponent(deleteName), { method: 'DELETE' });
          showToast('Deleted profile "' + deleteName + '"');
          await loadProfiles();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    document.getElementById('profileList').addEventListener('change', async (e) => {
      const input = e.target;
      const toggleName = input.getAttribute && input.getAttribute('data-toggle');
      if (!toggleName) return;
      try {
        await api('/api/profiles/' + encodeURIComponent(toggleName), {
          method: 'PATCH',
          body: JSON.stringify({ enabled: input.checked }),
        });
        showToast((input.checked ? 'Enabled' : 'Disabled') + ' "' + toggleName + '"');
        await loadProfiles();
      } catch (err) {
        showToast(err.message, 'error');
        input.checked = !input.checked;
      }
    });

    loadProfiles();
  </script>
</body>
</html>`;
}
