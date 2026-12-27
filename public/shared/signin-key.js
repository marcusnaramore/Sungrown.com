// Adds "Sign in with a key" under every "Sign in with Google" button on staff pages.
// A sign-in key works without Google (Admins make them on the Users page). See staff/access-keys.mjs.
const done = new WeakSet();
function add(link) {
  const anchor = link.closest('p') || link; if (done.has(anchor)) return; done.add(anchor);
  const f = document.createElement('form'); f.className = 'keyform'; f.autocomplete = 'off';
  f.style.cssText = 'margin-top:18px;max-width:420px';
  f.innerHTML = `<label for="sgkey" style="display:block;font-weight:600;margin-bottom:6px">Or sign in with a key</label>
    <div style="display:flex;gap:8px"><input id="sgkey" name="k" type="password" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" spellcheck="false" autocapitalize="characters" style="flex:1;min-width:0;padding:10px 12px;border:1px solid #c9cfc9;border-radius:8px;font:inherit;letter-spacing:.04em" required>
    <button class="btn" type="submit">Sign in</button></div>
    <p class="meta" style="margin-top:6px">Ask an Admin for a key if Google sign-in isn't working for you.</p><p class="keymsg" role="alert" style="color:#b42318;margin-top:4px"></p>`;
  f.onsubmit = async e => {
    e.preventDefault(); const msg = f.querySelector('.keymsg'), btn = f.querySelector('button'); msg.textContent = ''; btn.disabled = true;
    try {
      const r = await fetch('/api/returns/auth/key', {method: 'POST', credentials: 'same-origin', headers: {'content-type': 'application/json'}, body: JSON.stringify({key: f.k.value})});
      const d = await r.json().catch(() => ({})); if (!r.ok) throw Error(d.error || 'Sign-in failed.');
      location.reload();
    } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  };
  anchor.after(f);
}
const scan = () => document.querySelectorAll('a[href^="/api/returns/auth/google"]').forEach(add);
new MutationObserver(scan).observe(document.documentElement, {childList: true, subtree: true}); scan();
