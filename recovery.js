// recovery.js - password recovery with a personal RECOVERY CODE.
// Load this AFTER social.js (and social2.js). It needs the new "recovery" rule in Firebase.
//
// How it works (no email needed):
//  - When you sign up (or log in for the first time after this update) you get a recovery code like K7P2-9QXM-4TDB-HW3E.
//    It is shown ONCE. Write it down or take a screenshot.
//  - Your password is locked with that code (AES, a key made from the code with 200,000 rounds of PBKDF2) and the locked
//    copy is stored in the database. Without the code nobody can open it.
//  - "Forgot password?": enter your username + the code + a new password. The code opens your old password, we log in
//    with it, set the new password, and give you a fresh code.
//  - Password & recovery (in your profile): change your password any time. That also gives you a new code.
// The code works like a master key, so keep it as private as your password.

(function () {
  const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";            // no 0, O, 1 or I (they look alike)
  const keyOf = name => name.toLowerCase();

  // ---------- code + locking ----------
  function newCode() {
    const b = crypto.getRandomValues(new Uint8Array(16));   // 16 characters x 5 bits = 80 bits
    let s = "";
    for (const x of b) s += B32[x % 32];
    return s.match(/.{4}/g).join("-");
  }
  const clean = c => String(c).toUpperCase().replace(/[^A-Z2-9]/g, "");
  const b64 = u8 => btoa(String.fromCharCode(...u8));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

  async function deriveKey(code, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(clean(code)), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 200000, hash: "SHA-256" }, base,
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function lock(code, text) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(code, salt);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text)));
    return { s: b64(salt), i: b64(iv), c: b64(ct) };
  }
  async function unlock(code, blob) {                       // throws when the code is wrong
    const key = await deriveKey(code, unb64(blob.s));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.i) }, key, unb64(blob.c));
    return new TextDecoder().decode(pt);
  }

  // ---------- database ----------
  async function getBlob(name) {                            // readable by anyone, but useless without the code
    const res = await fetchTimeout(`${DB_URL}/recovery/${encodeURIComponent(keyOf(name))}.json`);
    if (!res.ok) throw new Error("Can't reach the server.");
    return res.json();
  }
  async function writeRecovery(password) {                  // lock the password with a brand new code
    const code = newCode();
    const blob = await lock(code, password);
    await dbCall("recovery/" + keyOf(Social.user.name), "PUT", blob);
    return code;
  }

  // ---------- screens ----------
  const css = document.createElement("style");
  css.textContent = `
#rcode, #forgot, #sec { background: #0e1a2c !important; }
#rcBox { margin: 14px 0 8px; padding: 14px 8px; border-radius: 12px; background: #0b141d; border: 2px dashed #ffd23f; color: #ffd23f;
  font: 800 22px/1.2 ui-monospace, Menlo, Consolas, monospace; letter-spacing: 1.5px; user-select: all; -webkit-user-select: all; }
#forgotBtn { margin-top: 12px; background: none !important; box-shadow: none !important; color: #9bb4cc !important; text-decoration: underline; font-size: 14px !important; padding: 6px 10px !important; }
.ov .chk { display: flex; gap: 8px; align-items: center; justify-content: center; margin: 12px 0 0; font-size: 14px; }
.ov .chk input { width: 18px; height: 18px; margin: 0; }
`;
  document.head.appendChild(css);

  function mk(id, html) {
    const d = document.createElement("div");
    d.id = id; d.className = "ov"; d.hidden = true; d.innerHTML = html;
    $("stage").appendChild(d);
    return d;
  }
  mk("forgot",
    `<div class="shead"><h2>Forgot password</h2><button id="fgBack" class="alt">Back</button></div>
     <p class="sub">Type your username, the recovery code you saved, and a new password.</p>
     <input id="fgName" type="text" maxlength="12" placeholder="Username" autocomplete="username">
     <input id="fgCode" type="text" maxlength="24" placeholder="Recovery code (XXXX-XXXX-XXXX-XXXX)" autocomplete="off" autocapitalize="characters" spellcheck="false">
     <input id="fgPass" type="password" placeholder="New password (6+ characters)" autocomplete="new-password">
     <p id="fgMsg" class="msg"></p>
     <div class="row"><button id="fgGo">Reset password</button></div>
     <p class="sub small">No recovery code? Ask the admin to reset your account, then sign up again with the same username.</p>`);
  mk("sec",
    `<div class="shead"><h2>Password &amp; recovery</h2><button id="scBack" class="alt">Back</button></div>
     <p class="sub">Change your password and get a fresh recovery code. Your old code stops working.</p>
     <input id="scCur" type="password" placeholder="Current password" autocomplete="current-password">
     <input id="scNew" type="password" placeholder="New password (leave empty to keep it)" autocomplete="new-password">
     <p id="scMsg" class="msg"></p>
     <div class="row"><button id="scGo">Save and get a new code</button></div>`);
  mk("rcode",
    `<h2 id="rcTitle">Your recovery code</h2>
     <p class="sub">Write this code down or take a screenshot. If you forget your password, this code is the ONLY way back into your account. It is shown just once.</p>
     <div id="rcBox"></div>
     <div class="row"><button id="rcCopy" class="alt">Copy code</button></div>
     <label class="chk"><input type="checkbox" id="rcOk"> I saved my code</label>
     <div class="row"><button id="rcGo" disabled>Continue</button></div>`);

  ["fgName", "fgCode", "fgPass", "scCur", "scNew"].forEach(id => $(id).addEventListener("keydown", e => e.stopPropagation()));

  // shows the code and waits until the player says they saved it
  function showCode(code, title) {
    return new Promise(resolve => {
      $("rcTitle").textContent = title || "Your recovery code";
      $("rcBox").textContent = code;
      $("rcOk").checked = false;
      $("rcGo").disabled = true;
      $("rcCopy").textContent = "Copy code";
      $("rcode").hidden = false;
      $("rcCopy").onclick = async () => {
        try { await navigator.clipboard.writeText(code); $("rcCopy").textContent = "Copied!"; }
        catch { const r = document.createRange(); r.selectNodeContents($("rcBox")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); $("rcCopy").textContent = "Selected - press copy"; }
      };
      $("rcOk").onchange = () => { $("rcGo").disabled = !$("rcOk").checked; };
      $("rcGo").onclick = () => { $("rcode").hidden = true; $("rcBox").textContent = ""; resolve(); };
    });
  }

  // ---------- sign up / log in (now with recovery) ----------
  const submit = (fn, isSignup) => async () => {
    const name = $("authName").value.trim(), pass = $("authPass").value;
    if (!validName(name)) { $("authMsg").textContent = "Username: 3-12 letters, numbers or _ only."; return; }
    if (pass.length < 6) { $("authMsg").textContent = "Password needs at least 6 characters."; return; }
    $("authMsg").textContent = "Please wait...";
    try {
      await fn(name, pass);
      let code = null;
      try {                                                 // a problem here must never block you from playing
        const has = isSignup ? false : !!(await getBlob(name));
        if (!has) code = await writeRecovery(pass);
      } catch (e) { console.warn("[recovery] could not set up the recovery code:", e); }
      if (code) await showCode(code, isSignup ? "Save your recovery code" : "Password recovery is now on");
      enterGame();
    } catch (e) {
      $("authMsg").textContent = e.message || "Something went wrong.";
    }
  };
  $("loginBtn").onclick = submit(logIn, false);
  $("signupBtn").onclick = submit(signUp, true);

  // ---------- Forgot password ----------
  const forgotBtn = document.createElement("button");
  forgotBtn.id = "forgotBtn"; forgotBtn.className = "alt"; forgotBtn.textContent = "Forgot password?";
  $("auth").querySelector(".row").after(forgotBtn);
  forgotBtn.onclick = () => {
    $("fgName").value = $("authName").value.trim();
    $("fgCode").value = ""; $("fgPass").value = ""; $("fgMsg").textContent = "";
    $("forgot").hidden = false;
  };
  $("fgBack").onclick = () => { $("forgot").hidden = true; };

  async function forgotReset(name, code, newPass) {
    let blob = null;
    try { blob = await getBlob(name); } catch { throw new Error("Can't reach the server. Check your internet."); }
    if (!blob) throw new Error("This account has no recovery code. Ask the admin to reset it.");
    let oldPass;
    try { oldPass = await unlock(code, blob); } catch { throw new Error("That recovery code is not right."); }
    let d;
    try {
      d = await authCall("signInWithPassword", { email: emailFor(name, await genFor(name)), password: oldPass });
    } catch { throw new Error("Recovery didn't work for this account. Ask the admin to reset it."); }
    Social.user = { uid: d.localId, name };
    setTokens(d);
    const d2 = await authCall("update", { idToken: d.idToken, password: newPass });   // set the new password
    setTokens(d2);
    await loadProfile();
    return writeRecovery(newPass);                          // the old code is used up: make a new one
  }

  $("fgGo").onclick = async () => {
    const name = $("fgName").value.trim(), code = $("fgCode").value.trim(), pass = $("fgPass").value, msg = $("fgMsg");
    if (!validName(name)) { msg.textContent = "Enter your username."; return; }
    if (clean(code).length < 16) { msg.textContent = "The recovery code has 16 letters and numbers."; return; }
    if (pass.length < 6) { msg.textContent = "New password needs at least 6 characters."; return; }
    msg.textContent = "Checking your code...";
    $("fgGo").disabled = true;
    try {
      const fresh = await forgotReset(name, code, pass);
      $("forgot").hidden = true;
      $("authPass").value = "";
      await showCode(fresh, "Password changed!");
      enterGame();
    } catch (e) {
      Social.user = null;
      msg.textContent = e.message || "Something went wrong.";
    }
    $("fgGo").disabled = false;
  };
  $("fgCode").addEventListener("keydown", e => { if (e.key === "Enter") $("fgPass").focus(); });
  $("fgPass").addEventListener("keydown", e => { if (e.key === "Enter") $("fgGo").click(); });

  // ---------- Change password / new code (inside your profile) ----------
  const secRow = document.createElement("div");
  secRow.className = "row";
  secRow.innerHTML = '<button class="alt" id="secBtn">Password &amp; recovery</button>';
  $("profSave").parentNode.before(secRow);
  $("secBtn").onclick = () => {
    $("scCur").value = ""; $("scNew").value = ""; $("scMsg").textContent = "";
    $("sec").hidden = false;
  };
  $("scBack").onclick = () => { $("sec").hidden = true; };

  $("scGo").onclick = async () => {
    const cur = $("scCur").value, nw = $("scNew").value, msg = $("scMsg"), u = Social.user;
    if (!u) return;
    if (!cur) { msg.textContent = "Type your current password."; return; }
    if (nw && nw.length < 6) { msg.textContent = "New password needs at least 6 characters."; return; }
    msg.textContent = "Please wait...";
    $("scGo").disabled = true;
    try {
      let d;
      try { d = await authCall("signInWithPassword", { email: emailFor(u.name, await genFor(u.name)), password: cur }); }
      catch (e) { throw new Error(/Wrong username or password/.test(e.message) ? "That is not your current password." : e.message); }
      setTokens(d);
      let finalPass = cur;
      if (nw) { const d2 = await authCall("update", { idToken: d.idToken, password: nw }); setTokens(d2); finalPass = nw; }
      const code = await writeRecovery(finalPass);
      $("sec").hidden = true;
      $("scCur").value = ""; $("scNew").value = "";
      await showCode(code, nw ? "Password changed" : "New recovery code");
    } catch (e) {
      msg.textContent = e.message || "Something went wrong.";
    }
    $("scGo").disabled = false;
  };

  window.FFRecovery = { newCode, lock, unlock };            // handy for testing
})();