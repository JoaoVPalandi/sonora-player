// Sonora Player — Autenticação, Sessão & Perfil de Usuário (dono: @accounts)
(function () {
  'use strict';

  const DEFAULT_AVATAR_URL = 'assets/avatar-default.svg';
  const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
  const ALLOWED_AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
  const LAST_USER_STORAGE_KEY = 'sonora_last_user_key';

  const EMAIL_REASON_MESSAGES = {
    format: 'Formato de e-mail inválido.',
    disposable: 'E-mails descartáveis ou temporários não são permitidos.',
    no_mx: 'Este domínio de e-mail não possui servidor de correio válido (sem registro MX).',
    dns_unavailable: 'Não foi possível validar o domínio via DNS no momento. Verifique sua conexão e tente novamente.'
  };

  let emailDebounceTimer = null;
  let emailAbortController = null;
  let emailCheckState = { email: '', status: 'idle', reason: '', message: '' };
  let isAuthSubmitting = false;
  let isAvatarUploading = false;
  let pendingPreviewBlobUrl = null;
  let listenersBound = false;

  function createGuestUser() {
    return {
      id: null,
      email: null,
      displayName: 'Convidado',
      bio: 'Entre ou crie uma conta para sincronizar suas playlists, curtidas e perfil.',
      avatarUrl: null,
      isAuthenticated: false,
      createdAt: null
    };
  }

  function getSafeAvatarUrl(user) {
    const u = user || (window.state && window.state.currentUser);
    if (!u || !u.isAuthenticated || !u.avatarUrl || typeof u.avatarUrl !== 'string') {
      return DEFAULT_AVATAR_URL;
    }
    const raw = u.avatarUrl.trim();
    if (!raw || raw.includes('..')) return DEFAULT_AVATAR_URL;
    if (raw.startsWith('/api/avatar/') || raw.startsWith('blob:')) {
      return raw;
    }
    return DEFAULT_AVATAR_URL;
  }

  function normalizeServerUser(serverUser, bio) {
    if (!serverUser || !serverUser.id) return createGuestUser();
    return {
      id: serverUser.id,
      email: serverUser.email || '',
      displayName: serverUser.displayName || 'Ouvinte Sonora',
      bio: typeof bio === 'string' ? bio : '',
      avatarUrl: serverUser.avatarUrl || null,
      isAuthenticated: true,
      createdAt: serverUser.createdAt || null
    };
  }

  function isValidPasswordRules(pwd) {
    if (typeof pwd !== 'string' || pwd.length < 8 || pwd.length > 128) return false;
    return /\p{L}/u.test(pwd) && /\d/.test(pwd);
  }

  function getPasswordMissingParts(pwd) {
    const missing = [];
    if (!pwd || pwd.length < 8) missing.push('mínimo 8 caracteres');
    if (pwd && pwd.length > 128) missing.push('máximo 128 caracteres');
    if (!/\p{L}/u.test(pwd || '')) missing.push('pelo menos 1 letra');
    if (!/\d/.test(pwd || '')) missing.push('pelo menos 1 dígito');
    return missing;
  }

  function revokePendingBlobUrl() {
    if (pendingPreviewBlobUrl) {
      try { URL.revokeObjectURL(pendingPreviewBlobUrl); } catch (_) {}
      pendingPreviewBlobUrl = null;
    }
  }

  function setFeedbackEl(el, text, tone) {
    if (!el) return;
    el.textContent = text || '';
    if (!text) {
      el.style.color = '';
      return;
    }
    if (tone === 'ok') el.style.color = 'var(--sonora-success, #46b484)';
    else if (tone === 'error') el.style.color = 'var(--sonora-danger, #e05a5a)';
    else el.style.color = 'var(--sp-subtext, #a6acb8)';
  }

  function showFormError(elId, msg) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (!msg) {
      el.textContent = '';
      el.style.display = 'none';
    } else {
      el.textContent = msg;
      el.style.display = 'block';
    }
  }

  function mapEmailReasonMessage(reason, fallback) {
    return EMAIL_REASON_MESSAGES[reason] || fallback || 'Não foi possível validar este e-mail.';
  }

  async function parseJsonSafe(resp) {
    try {
      return await resp.json();
    } catch (_) {
      return null;
    }
  }

  async function checkEmailOnServer(email) {
    const normalized = (email || '').trim().toLowerCase();
    const feedbackEl = document.getElementById('authEmailFeedback');

    if (!normalized) {
      emailCheckState = { email: '', status: 'idle', reason: '', message: '' };
      setFeedbackEl(feedbackEl, '', 'neutral');
      return { ok: false, reason: 'format', message: 'Informe um endereço de e-mail.' };
    }

    if (emailAbortController) {
      try { emailAbortController.abort(); } catch (_) {}
    }
    emailAbortController = new AbortController();

    emailCheckState = { email: normalized, status: 'checking', reason: '', message: '' };
    setFeedbackEl(feedbackEl, 'Verificando e-mail e domínio DNS...', 'neutral');

    try {
      const resp = await fetch('/api/auth/check-email', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalized }),
        signal: emailAbortController.signal
      });

      const data = await parseJsonSafe(resp);
      if (data && data.ok === true) {
        emailCheckState = { email: normalized, status: 'valid', reason: '', message: 'E-mail válido.' };
        setFeedbackEl(feedbackEl, '✓ E-mail válido', 'ok');
        return { ok: true };
      }

      const reason = (data && data.reason) || 'format';
      const msg = mapEmailReasonMessage(reason, data && data.error);
      emailCheckState = { email: normalized, status: 'invalid', reason, message: msg };
      setFeedbackEl(feedbackEl, msg, 'error');
      return { ok: false, reason, message: msg };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { ok: false, aborted: true };
      }
      const msg = EMAIL_REASON_MESSAGES.dns_unavailable;
      emailCheckState = { email: normalized, status: 'invalid', reason: 'dns_unavailable', message: msg };
      setFeedbackEl(feedbackEl, msg, 'error');
      return { ok: false, reason: 'dns_unavailable', message: msg };
    }
  }

  function handleAuthEmailInput() {
    if (!window.state || window.state.authMode !== 'register') return;
    showFormError('authFormError', '');
    const input = document.getElementById('authEmail');
    const feedbackEl = document.getElementById('authEmailFeedback');
    const val = (input ? input.value : '').trim().toLowerCase();

    if (emailDebounceTimer) {
      clearTimeout(emailDebounceTimer);
      emailDebounceTimer = null;
    }
    if (emailAbortController) {
      try { emailAbortController.abort(); } catch (_) {}
      emailAbortController = null;
    }

    if (!val) {
      emailCheckState = { email: '', status: 'idle', reason: '', message: '' };
      setFeedbackEl(feedbackEl, '', 'neutral');
      return;
    }

    emailCheckState = { email: val, status: 'checking', reason: '', message: '' };
    setFeedbackEl(feedbackEl, 'Verificando e-mail...', 'neutral');

    emailDebounceTimer = setTimeout(() => {
      checkEmailOnServer(val);
    }, 400);
  }

  function handleAuthPasswordInput() {
    if (!window.state || window.state.authMode !== 'register') return;
    showFormError('authFormError', '');
    const pwdInput = document.getElementById('authPassword');
    const feedbackEl = document.getElementById('authPasswordFeedback');
    const val = pwdInput ? pwdInput.value : '';

    if (!val) {
      setFeedbackEl(feedbackEl, 'Mínimo 8 caracteres, com pelo menos 1 letra e 1 dígito.', 'neutral');
      return;
    }
    const missing = getPasswordMissingParts(val);
    if (missing.length === 0) {
      setFeedbackEl(feedbackEl, '✓ Senha forte atende aos requisitos.', 'ok');
    } else {
      setFeedbackEl(feedbackEl, 'Falta: ' + missing.join(', ') + '.', 'error');
    }
  }

  function bindAccountEventListeners() {
    if (listenersBound) return;
    listenersBound = true;

    const authEmailEl = document.getElementById('authEmail');
    const authPassEl = document.getElementById('authPassword');
    const authNameEl = document.getElementById('authDisplayName');
    const avatarInputEl = document.getElementById('editProfileAvatarInput');
    const chooseAvatarBtn = document.getElementById('btnChooseAvatar');
    const pwdNewEl = document.getElementById('pwdNewInput');
    const pwdConfirmEl = document.getElementById('pwdNewConfirmInput');
    const pwdCurrentEl = document.getElementById('pwdCurrentInput');
    const delPwdEl = document.getElementById('deleteAccountPasswordInput');

    if (authEmailEl) {
      authEmailEl.addEventListener('input', handleAuthEmailInput);
      authEmailEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });
    }
    if (authPassEl) {
      authPassEl.addEventListener('input', handleAuthPasswordInput);
      authPassEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });
    }
    if (authNameEl) {
      authNameEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAuth(); });
    }

    if (chooseAvatarBtn && avatarInputEl) {
      chooseAvatarBtn.addEventListener('click', () => avatarInputEl.click());
    }
    if (avatarInputEl) {
      avatarInputEl.addEventListener('change', handleAvatarFileSelected);
    }

    ['topAvatarImg', 'profileBigAvatar', 'editProfileAvatarPreview'].forEach((id) => {
      const img = document.getElementById(id);
      if (img) {
        img.addEventListener('error', () => {
          if (img.getAttribute('src') !== DEFAULT_AVATAR_URL) {
            img.src = DEFAULT_AVATAR_URL;
          }
        });
      }
    });

    if (pwdNewEl) {
      pwdNewEl.addEventListener('input', updateChangePasswordFeedback);
    }
    if (pwdConfirmEl) {
      pwdConfirmEl.addEventListener('input', updateChangePasswordFeedback);
      pwdConfirmEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitPasswordChange(); });
    }
    if (pwdCurrentEl) {
      pwdCurrentEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitPasswordChange(); });
    }
    if (delPwdEl) {
      delPwdEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitDeleteAccount(); });
    }

    window.addEventListener('click', (e) => {
      const userChip = document.getElementById('userChipBtn');
      const dropdown = document.getElementById('userMenuDropdown');
      if (userChip && dropdown && !userChip.contains(e.target)) {
        dropdown.classList.remove('open');
      }
    });
  }

  function updateChangePasswordFeedback() {
    const newPwd = (document.getElementById('pwdNewInput') || {}).value || '';
    const confirmPwd = (document.getElementById('pwdNewConfirmInput') || {}).value || '';
    const fb = document.getElementById('pwdFeedback');
    if (!fb) return;

    if (!newPwd && !confirmPwd) {
      setFeedbackEl(fb, 'Mínimo 8 caracteres, com pelo menos 1 letra e 1 dígito.', 'neutral');
      return;
    }
    const missing = getPasswordMissingParts(newPwd);
    if (missing.length > 0) {
      setFeedbackEl(fb, 'Nova senha precisa de: ' + missing.join(', ') + '.', 'error');
      return;
    }
    if (confirmPwd && newPwd !== confirmPwd) {
      setFeedbackEl(fb, 'As senhas não coincidem.', 'error');
      return;
    }
    setFeedbackEl(fb, confirmPwd ? '✓ Nova senha válida.' : '✓ Requisitos atingidos. Confirme abaixo.', 'ok');
  }

  function openAuthModal(mode) {
    bindAccountEventListeners();
    if (!window.state) return;

    const targetMode = mode === 'register' ? 'register' : 'login';
    window.state.authMode = targetMode;

    const modal = document.getElementById('modalAuth');
    if (modal) modal.classList.add('open');

    const isLogin = targetMode === 'login';
    const titleEl = document.getElementById('authModalTitle');
    const submitBtn = document.getElementById('authSubmitBtn');
    const switchBtn = document.getElementById('authSwitchModeBtn');
    const nameGroup = document.getElementById('authDisplayNameGroup');
    const emailInput = document.getElementById('authEmail');
    const passInput = document.getElementById('authPassword');

    if (titleEl) titleEl.textContent = isLogin ? 'Entrar no Sonora' : 'Criar Conta no Sonora';
    if (submitBtn) {
      submitBtn.textContent = isLogin ? 'Entrar' : 'Cadastrar';
      submitBtn.disabled = false;
    }
    if (switchBtn) switchBtn.textContent = isLogin ? 'Não tem conta? Cadastre-se' : 'Já tem conta? Entrar';
    if (nameGroup) nameGroup.style.display = isLogin ? 'none' : 'flex';
    if (passInput) passInput.setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');

    showFormError('authFormError', '');
    emailCheckState = { email: '', status: 'idle', reason: '', message: '' };

    if (isLogin) {
      setFeedbackEl(document.getElementById('authEmailFeedback'), '', 'neutral');
      setFeedbackEl(document.getElementById('authPasswordFeedback'), '', 'neutral');
    } else {
      handleAuthEmailInput();
      handleAuthPasswordInput();
    }

    if (emailInput) setTimeout(() => emailInput.focus(), 50);
  }

  function toggleAuthMode() {
    const current = (window.state && window.state.authMode) || 'login';
    openAuthModal(current === 'login' ? 'register' : 'login');
  }

  async function applyAuthenticatedUser(serverUser, options) {
    const opts = options || {};
    const prevKey = localStorage.getItem(LAST_USER_STORAGE_KEY) || 'guest';
    const nextKey = serverUser && serverUser.id ? serverUser.id : 'guest';
    const switchedAccount = Boolean(opts.isAccountSwitch) || (prevKey !== nextKey);

    if (switchedAccount && window.SonoraDB && typeof window.SonoraDB.resetLocalUserState === 'function') {
      window.SonoraDB.resetLocalUserState();
    }

    try {
      localStorage.setItem(LAST_USER_STORAGE_KEY, nextKey);
    } catch (_) {}

    const userObj = normalizeServerUser(serverUser, '');
    if (window.state) {
      window.state.currentUser = userObj;
    }

    if (window.SonoraDB && typeof window.SonoraDB.loadFromBackend === 'function') {
      await window.SonoraDB.loadFromBackend({ clearLocalFirst: switchedAccount });
    }
    if (window.SonoraDB && typeof window.SonoraDB.refreshDownloads === 'function') {
      await window.SonoraDB.refreshDownloads(true);
    }

    if (typeof window.saveStorage === 'function') {
      try {
        localStorage.setItem('sonora_active_user', JSON.stringify(window.state.currentUser));
      } catch (_) {}
    }

    updateProfileUI();
    if (typeof window.updateGreeting === 'function') window.updateGreeting();
  }

  async function submitAuth() {
    bindAccountEventListeners();
    if (!window.state || isAuthSubmitting) return;

    const emailEl = document.getElementById('authEmail');
    const passEl = document.getElementById('authPassword');
    const nameEl = document.getElementById('authDisplayName');
    const submitBtn = document.getElementById('authSubmitBtn');

    const email = (emailEl ? emailEl.value : '').trim().toLowerCase();
    const password = passEl ? passEl.value : '';
    const displayName = (nameEl ? nameEl.value : '').trim();
    const isRegister = window.state.authMode === 'register';

    showFormError('authFormError', '');

    if (!email || !password) {
      showFormError('authFormError', 'Preencha e-mail e senha.');
      return;
    }

    if (isRegister) {
      if (!displayName || displayName.length > 80) {
        showFormError('authFormError', 'Informe um nome de exibição válido (até 80 caracteres).');
        return;
      }
      if (!isValidPasswordRules(password)) {
        showFormError('authFormError', 'A senha deve ter pelo menos 8 caracteres, contendo pelo menos 1 letra e 1 dígito.');
        return;
      }

      if (emailDebounceTimer) {
        clearTimeout(emailDebounceTimer);
        emailDebounceTimer = null;
      }

      if (emailCheckState.email !== email || emailCheckState.status !== 'valid') {
        if (submitBtn) submitBtn.disabled = true;
        const checkResult = await checkEmailOnServer(email);
        if (submitBtn) submitBtn.disabled = false;
        if (!checkResult.ok) {
          if (!checkResult.aborted) {
            showFormError('authFormError', checkResult.message);
          }
          return;
        }
      }
    }

    isAuthSubmitting = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = isRegister ? 'Cadastrando...' : 'Entrando...';
    }

    try {
      const endpoint = isRegister ? '/api/auth/register' : '/api/auth/login';
      const payload = isRegister ? { email, password, displayName } : { email, password };

      const resp = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await parseJsonSafe(resp);
      if (!resp.ok || !data || !data.ok || !data.user) {
        const msg = (data && data.reason && EMAIL_REASON_MESSAGES[data.reason]) ||
          (data && data.error) ||
          (resp.status === 429
            ? 'Muitas tentativas de login. Aguarde alguns minutos e tente novamente.'
            : 'Não foi possível autenticar. Verifique os dados informados.');
        showFormError('authFormError', msg);
        return;
      }

      if (passEl) passEl.value = '';
      if (nameEl) nameEl.value = '';
      if (typeof window.closeModal === 'function') window.closeModal('modalAuth');

      await applyAuthenticatedUser(data.user, { isAccountSwitch: true });
      if (typeof window.showToast === 'function') {
        window.showToast(isRegister
          ? `Conta criada! Bem-vindo, ${data.user.displayName}!`
          : `Sessão iniciada como ${data.user.displayName}`);
      }
    } catch (_) {
      showFormError('authFormError', 'Falha de comunicação com o servidor local do Sonora.');
    } finally {
      isAuthSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = isRegister ? 'Cadastrar' : 'Entrar';
      }
    }
  }

  async function logoutUser() {
    const dropdown = document.getElementById('userMenuDropdown');
    if (dropdown) dropdown.classList.remove('open');

    if (window.SonoraDB && typeof window.SonoraDB.flushBeforeUserSwitch === 'function') {
      await window.SonoraDB.flushBeforeUserSwitch();
    }

    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin'
      });
    } catch (_) {}

    if (window.SonoraDB && typeof window.SonoraDB.resetLocalUserState === 'function') {
      window.SonoraDB.resetLocalUserState();
    }

    try {
      localStorage.setItem(LAST_USER_STORAGE_KEY, 'guest');
    } catch (_) {}

    if (window.state) {
      window.state.currentUser = createGuestUser();
    }

    if (window.SonoraDB && typeof window.SonoraDB.loadFromBackend === 'function') {
      await window.SonoraDB.loadFromBackend({ clearLocalFirst: true });
    }
    if (window.SonoraDB && typeof window.SonoraDB.refreshDownloads === 'function') {
      await window.SonoraDB.refreshDownloads(true);
    }

    updateProfileUI();
    if (typeof window.updateGreeting === 'function') window.updateGreeting();
    if (typeof window.showToast === 'function') window.showToast('Sessão encerrada.');
  }

  function toggleUserMenu() {
    const dropdown = document.getElementById('userMenuDropdown');
    if (dropdown) dropdown.classList.toggle('open');
  }

  function updateProfileUI() {
    if (!window.state) return;
    const u = window.state.currentUser || createGuestUser();
    const isAuth = Boolean(u.isAuthenticated);
    const avatarSrc = getSafeAvatarUrl(u);

    const topNameEl = document.getElementById('topUserName');
    const topAvatarEl = document.getElementById('topAvatarImg');
    const topAuthBtn = document.getElementById('topAuthBtn');
    const profileNameEl = document.getElementById('profileNameBig');
    const profileEmailEl = document.getElementById('profileEmailBig');
    const profileBioEl = document.getElementById('profileBioBig');
    const profileAvatarEl = document.getElementById('profileBigAvatar');

    if (topNameEl) topNameEl.textContent = u.displayName || 'Convidado';
    if (topAvatarEl && topAvatarEl.getAttribute('src') !== avatarSrc) {
      topAvatarEl.src = avatarSrc;
    }
    if (topAuthBtn) {
      topAuthBtn.style.display = isAuth ? 'none' : '';
    }

    if (profileNameEl) {
      profileNameEl.textContent = isAuth ? (u.displayName || 'Ouvinte Sonora') : 'Convidado';
    }
    if (profileEmailEl) {
      profileEmailEl.textContent = isAuth
        ? (u.email || '')
        : 'Modo convidado — entre ou crie uma conta para salvar seu perfil na nuvem local.';
    }
    if (profileBioEl) {
      profileBioEl.textContent = u.bio || (isAuth ? 'Ouvinte Sonora Player.' : 'Faça login para personalizar seu perfil.');
    }
    if (profileAvatarEl && profileAvatarEl.getAttribute('src') !== avatarSrc) {
      profileAvatarEl.src = avatarSrc;
    }

    // Menu items & Profile action buttons visibility
    const menuEditBtn = document.getElementById('menuEditProfileBtn');
    const menuLogoutBtn = document.getElementById('menuLogoutBtn');
    const menuLoginBtn = document.getElementById('menuLoginBtn');
    const menuRegisterBtn = document.getElementById('menuRegisterBtn');

    if (menuEditBtn) menuEditBtn.style.display = isAuth ? '' : 'none';
    if (menuLogoutBtn) menuLogoutBtn.style.display = isAuth ? '' : 'none';
    if (menuLoginBtn) menuLoginBtn.style.display = isAuth ? 'none' : '';
    if (menuRegisterBtn) menuRegisterBtn.style.display = isAuth ? 'none' : '';

    const profEditBtn = document.getElementById('profileEditBtn');
    const profPwdBtn = document.getElementById('profilePasswordBtn');
    const profLogoutBtn = document.getElementById('profileLogoutBtn');
    const profDelBtn = document.getElementById('profileDeleteBtn');
    const profAuthBtn = document.getElementById('profileAuthBtn');

    if (profEditBtn) profEditBtn.style.display = isAuth ? '' : 'none';
    if (profPwdBtn) profPwdBtn.style.display = isAuth ? '' : 'none';
    if (profLogoutBtn) profLogoutBtn.style.display = isAuth ? '' : 'none';
    if (profDelBtn) profDelBtn.style.display = isAuth ? '' : 'none';
    if (profAuthBtn) profAuthBtn.style.display = isAuth ? 'none' : '';

    const likedTotalEl = document.getElementById('statLikedTotal');
    const playlistsTotalEl = document.getElementById('statPlaylistsTotal');
    const playedTotalEl = document.getElementById('statPlayedTotal');
    const downloadedTotalEl = document.getElementById('statDownloadedTotal');

    if (likedTotalEl) likedTotalEl.textContent = String((window.state.likedTracks || []).length);
    if (playlistsTotalEl) playlistsTotalEl.textContent = String((window.state.playlists || []).length);
    if (playedTotalEl) playedTotalEl.textContent = String((window.state.history || []).length);
    if (downloadedTotalEl && window.SonoraDB && typeof window.SonoraDB.getDownloads === 'function') {
      downloadedTotalEl.textContent = String(window.SonoraDB.getDownloads().length);
    }

    if (typeof window.renderTracksTable === 'function') {
      window.renderTracksTable((window.state.likedTracks || []).slice(0, 10), 'profileLikedTracksContainer');
    }
  }

  function openEditProfileModal() {
    bindAccountEventListeners();
    if (!window.state) return;
    if (!window.state.currentUser || !window.state.currentUser.isAuthenticated) {
      openAuthModal('login');
      return;
    }

    revokePendingBlobUrl();
    showFormError('editProfileError', '');

    const u = window.state.currentUser;
    const nameInput = document.getElementById('editProfileName');
    const bioInput = document.getElementById('editProfileBio');
    const previewImg = document.getElementById('editProfileAvatarPreview');
    const fileInput = document.getElementById('editProfileAvatarInput');
    const statusEl = document.getElementById('editProfileAvatarStatus');
    const removeBtn = document.getElementById('btnRemoveAvatar');

    if (nameInput) nameInput.value = u.displayName || '';
    if (bioInput) bioInput.value = u.bio || '';
    if (previewImg) previewImg.src = getSafeAvatarUrl(u);
    if (fileInput) fileInput.value = '';
    if (statusEl) statusEl.textContent = 'PNG, JPEG ou WebP até 2 MB';
    if (removeBtn) removeBtn.disabled = !u.avatarUrl;

    const modal = document.getElementById('modalEditProfile');
    if (modal) modal.classList.add('open');
  }

  async function handleAvatarFileSelected(e) {
    const input = e.target;
    const file = input && input.files && input.files[0];
    if (!file || isAvatarUploading) return;

    showFormError('editProfileError', '');
    const previewImg = document.getElementById('editProfileAvatarPreview');
    const statusEl = document.getElementById('editProfileAvatarStatus');
    const chooseBtn = document.getElementById('btnChooseAvatar');
    const removeBtn = document.getElementById('btnRemoveAvatar');

    if (!ALLOWED_AVATAR_TYPES.has(file.type)) {
      showFormError('editProfileError', 'Formato inválido. Selecione uma imagem PNG, JPEG ou WebP.');
      input.value = '';
      return;
    }

    if (file.size > MAX_AVATAR_BYTES) {
      showFormError('editProfileError', 'A imagem excede o limite de 2 MB.');
      input.value = '';
      return;
    }

    revokePendingBlobUrl();
    const blobUrl = URL.createObjectURL(file);
    pendingPreviewBlobUrl = blobUrl;
    if (previewImg) previewImg.src = blobUrl;

    isAvatarUploading = true;
    if (chooseBtn) chooseBtn.disabled = true;
    if (removeBtn) removeBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'Enviando foto...';

    try {
      const resp = await fetch('/api/auth/avatar', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': file.type },
        body: file
      });
      const data = await parseJsonSafe(resp);
      if (!resp.ok || !data || !data.ok || !data.user) {
        const msg = (data && data.error) || 'Não foi possível enviar a foto de perfil.';
        showFormError('editProfileError', msg);
        if (previewImg) previewImg.src = getSafeAvatarUrl(window.state && window.state.currentUser);
        if (statusEl) statusEl.textContent = 'PNG, JPEG ou WebP até 2 MB';
        return;
      }

      const currentBio = window.state && window.state.currentUser ? window.state.currentUser.bio : '';
      window.state.currentUser = normalizeServerUser(data.user, currentBio);
      try {
        localStorage.setItem('sonora_active_user', JSON.stringify(window.state.currentUser));
      } catch (_) {}

      const finalAvatar = getSafeAvatarUrl(window.state.currentUser);
      if (previewImg) previewImg.src = finalAvatar;
      if (statusEl) statusEl.textContent = 'Foto atualizada!';
      updateProfileUI();
      if (typeof window.showToast === 'function') window.showToast('Foto de perfil atualizada!');
    } catch (_) {
      showFormError('editProfileError', 'Erro de rede ao enviar a foto.');
      if (previewImg) previewImg.src = getSafeAvatarUrl(window.state && window.state.currentUser);
      if (statusEl) statusEl.textContent = 'PNG, JPEG ou WebP até 2 MB';
    } finally {
      revokePendingBlobUrl();
      isAvatarUploading = false;
      if (chooseBtn) chooseBtn.disabled = false;
      if (removeBtn) removeBtn.disabled = !(window.state && window.state.currentUser && window.state.currentUser.avatarUrl);
      input.value = '';
    }
  }

  async function removeProfileAvatar() {
    if (isAvatarUploading || !window.state || !window.state.currentUser || !window.state.currentUser.isAuthenticated) {
      return;
    }

    showFormError('editProfileError', '');
    const previewImg = document.getElementById('editProfileAvatarPreview');
    const statusEl = document.getElementById('editProfileAvatarStatus');
    const removeBtn = document.getElementById('btnRemoveAvatar');

    isAvatarUploading = true;
    if (removeBtn) removeBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'Removendo foto...';

    try {
      const resp = await fetch('/api/auth/avatar', {
        method: 'DELETE',
        credentials: 'same-origin'
      });
      const data = await parseJsonSafe(resp);
      if (!resp.ok || !data || !data.ok || !data.user) {
        showFormError('editProfileError', (data && data.error) || 'Não foi possível remover a foto.');
        if (statusEl) statusEl.textContent = 'PNG, JPEG ou WebP até 2 MB';
        return;
      }

      revokePendingBlobUrl();
      const currentBio = window.state.currentUser.bio || '';
      window.state.currentUser = normalizeServerUser(data.user, currentBio);
      try {
        localStorage.setItem('sonora_active_user', JSON.stringify(window.state.currentUser));
      } catch (_) {}

      if (previewImg) previewImg.src = DEFAULT_AVATAR_URL;
      if (statusEl) statusEl.textContent = 'Foto removida (usando silhueta padrão).';
      updateProfileUI();
      if (typeof window.showToast === 'function') window.showToast('Foto removida. Usando avatar padrão.');
    } catch (_) {
      showFormError('editProfileError', 'Erro de rede ao remover a foto.');
    } finally {
      isAvatarUploading = false;
      if (removeBtn) removeBtn.disabled = !(window.state && window.state.currentUser && window.state.currentUser.avatarUrl);
    }
  }

  async function saveProfileEdit() {
    if (!window.state || !window.state.currentUser || !window.state.currentUser.isAuthenticated) {
      openAuthModal('login');
      return;
    }

    showFormError('editProfileError', '');
    const nameInput = document.getElementById('editProfileName');
    const bioInput = document.getElementById('editProfileBio');

    const displayName = (nameInput ? nameInput.value : '').trim();
    const bio = (bioInput ? bioInput.value : '').trim();

    if (!displayName || displayName.length > 80) {
      showFormError('editProfileError', 'Informe um nome de exibição válido (até 80 caracteres).');
      return;
    }

    try {
      const resp = await fetch('/api/auth/profile', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName })
      });
      const data = await parseJsonSafe(resp);
      if (!resp.ok || !data || !data.ok || !data.user) {
        showFormError('editProfileError', (data && data.error) || 'Erro ao atualizar perfil.');
        return;
      }

      window.state.currentUser = normalizeServerUser(data.user, bio);
      if (typeof window.saveStorage === 'function') window.saveStorage();
      if (window.SonoraDB && typeof window.SonoraDB.syncToBackend === 'function') {
        window.SonoraDB.syncToBackend(false);
      }

      revokePendingBlobUrl();
      updateProfileUI();
      if (typeof window.updateGreeting === 'function') window.updateGreeting();
      if (typeof window.closeModal === 'function') window.closeModal('modalEditProfile');
      if (typeof window.showToast === 'function') window.showToast('Perfil atualizado com sucesso!');
    } catch (_) {
      showFormError('editProfileError', 'Falha de comunicação com o servidor local.');
    }
  }

  function openChangePasswordModal() {
    bindAccountEventListeners();
    if (!window.state || !window.state.currentUser || !window.state.currentUser.isAuthenticated) {
      openAuthModal('login');
      return;
    }

    const curEl = document.getElementById('pwdCurrentInput');
    const newEl = document.getElementById('pwdNewInput');
    const confEl = document.getElementById('pwdNewConfirmInput');
    if (curEl) curEl.value = '';
    if (newEl) newEl.value = '';
    if (confEl) confEl.value = '';

    showFormError('pwdFormError', '');
    setFeedbackEl(document.getElementById('pwdFeedback'), 'Mínimo 8 caracteres, com pelo menos 1 letra e 1 dígito.', 'neutral');

    const modal = document.getElementById('modalChangePassword');
    if (modal) modal.classList.add('open');
    if (curEl) setTimeout(() => curEl.focus(), 50);
  }

  async function submitPasswordChange() {
    if (!window.state || !window.state.currentUser || !window.state.currentUser.isAuthenticated) {
      openAuthModal('login');
      return;
    }

    showFormError('pwdFormError', '');
    const curEl = document.getElementById('pwdCurrentInput');
    const newEl = document.getElementById('pwdNewInput');
    const confEl = document.getElementById('pwdNewConfirmInput');

    const current = curEl ? curEl.value : '';
    const nextPwd = newEl ? newEl.value : '';
    const confirmPwd = confEl ? confEl.value : '';

    if (!current || !nextPwd) {
      showFormError('pwdFormError', 'Preencha a senha atual e a nova senha.');
      return;
    }
    if (!isValidPasswordRules(nextPwd)) {
      showFormError('pwdFormError', 'A nova senha deve ter pelo menos 8 caracteres, com pelo menos 1 letra e 1 dígito.');
      return;
    }
    if (nextPwd !== confirmPwd) {
      showFormError('pwdFormError', 'A confirmação da nova senha não coincide.');
      return;
    }

    try {
      const resp = await fetch('/api/auth/password', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current, new: nextPwd })
      });
      const data = await parseJsonSafe(resp);
      if (!resp.ok || !data || !data.ok) {
        showFormError('pwdFormError', (data && data.error) || 'Não foi possível alterar a senha.');
        return;
      }

      if (curEl) curEl.value = '';
      if (newEl) newEl.value = '';
      if (confEl) confEl.value = '';
      if (typeof window.closeModal === 'function') window.closeModal('modalChangePassword');
      if (typeof window.showToast === 'function') window.showToast('Senha alterada com sucesso!');
    } catch (_) {
      showFormError('pwdFormError', 'Falha de comunicação com o servidor.');
    }
  }

  function openDeleteAccountModal() {
    bindAccountEventListeners();
    if (!window.state || !window.state.currentUser || !window.state.currentUser.isAuthenticated) {
      openAuthModal('login');
      return;
    }

    const pwdEl = document.getElementById('deleteAccountPasswordInput');
    if (pwdEl) pwdEl.value = '';
    showFormError('deleteAccountError', '');

    const modal = document.getElementById('modalDeleteAccount');
    if (modal) modal.classList.add('open');
    if (pwdEl) setTimeout(() => pwdEl.focus(), 50);
  }

  async function submitDeleteAccount() {
    if (!window.state || !window.state.currentUser || !window.state.currentUser.isAuthenticated) {
      return;
    }

    showFormError('deleteAccountError', '');
    const pwdEl = document.getElementById('deleteAccountPasswordInput');
    const password = pwdEl ? pwdEl.value : '';

    if (!password) {
      showFormError('deleteAccountError', 'Digite sua senha atual para confirmar a exclusão.');
      return;
    }

    try {
      const resp = await fetch('/api/auth/account', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      const data = await parseJsonSafe(resp);
      if (!resp.ok || !data || !data.ok) {
        showFormError('deleteAccountError', (data && data.error) || 'Não foi possível excluir a conta.');
        return;
      }

      if (pwdEl) pwdEl.value = '';
      if (typeof window.closeModal === 'function') window.closeModal('modalDeleteAccount');

      if (window.SonoraDB && typeof window.SonoraDB.resetLocalUserState === 'function') {
        window.SonoraDB.resetLocalUserState();
      }
      try {
        localStorage.setItem(LAST_USER_STORAGE_KEY, 'guest');
      } catch (_) {}

      window.state.currentUser = createGuestUser();
      if (window.SonoraDB && typeof window.SonoraDB.loadFromBackend === 'function') {
        await window.SonoraDB.loadFromBackend({ clearLocalFirst: true });
      }
      if (window.SonoraDB && typeof window.SonoraDB.refreshDownloads === 'function') {
        await window.SonoraDB.refreshDownloads(true);
      }

      updateProfileUI();
      if (typeof window.updateGreeting === 'function') window.updateGreeting();
      if (typeof window.switchNav === 'function') window.switchNav('home');
      if (typeof window.showToast === 'function') window.showToast('Sua conta foi excluída permanentemente.');
    } catch (_) {
      showFormError('deleteAccountError', 'Falha de comunicação com o servidor.');
    }
  }

  async function initAccounts() {
    bindAccountEventListeners();
    try { localStorage.removeItem('sonora_users'); } catch (_) {}

    const prevKey = localStorage.getItem(LAST_USER_STORAGE_KEY) || 'guest';

    try {
      const resp = await fetch('/api/auth/session', {
        method: 'GET',
        credentials: 'same-origin'
      });
      const data = await parseJsonSafe(resp);

      if (resp.ok && data && data.ok && data.user) {
        const switched = prevKey !== data.user.id;
        if (switched && window.SonoraDB && typeof window.SonoraDB.resetLocalUserState === 'function') {
          window.SonoraDB.resetLocalUserState();
        }
        try { localStorage.setItem(LAST_USER_STORAGE_KEY, data.user.id); } catch (_) {}

        if (window.state) {
          window.state.currentUser = normalizeServerUser(data.user, '');
          try {
            localStorage.setItem('sonora_active_user', JSON.stringify(window.state.currentUser));
          } catch (_) {}
        }

        if (window.SonoraDB && typeof window.SonoraDB.loadFromBackend === 'function') {
          await window.SonoraDB.loadFromBackend({ clearLocalFirst: switched });
        }
      } else {
        const switchedFromAuthUser = prevKey !== 'guest';
        if (switchedFromAuthUser && window.SonoraDB && typeof window.SonoraDB.resetLocalUserState === 'function') {
          window.SonoraDB.resetLocalUserState();
        }
        try { localStorage.setItem(LAST_USER_STORAGE_KEY, 'guest'); } catch (_) {}

        if (window.state) {
          window.state.currentUser = createGuestUser();
          try {
            localStorage.setItem('sonora_active_user', JSON.stringify(window.state.currentUser));
          } catch (_) {}
        }

        if (window.SonoraDB && typeof window.SonoraDB.loadFromBackend === 'function') {
          await window.SonoraDB.loadFromBackend({ clearLocalFirst: switchedFromAuthUser });
        }
      }
    } catch (_) {
      if (window.state && (!window.state.currentUser || !window.state.currentUser.isAuthenticated)) {
        window.state.currentUser = createGuestUser();
      }
    }

    if (window.SonoraDB && typeof window.SonoraDB.refreshDownloads === 'function') {
      await window.SonoraDB.refreshDownloads(true);
    }

    updateProfileUI();
    if (typeof window.updateGreeting === 'function') window.updateGreeting();
  }

  // Override closeModal wrapper if needed to revoke stray blob preview URL when closing edit modal
  const origCloseModal = window.closeModal;
  window.closeModal = function (modalId) {
    if (modalId === 'modalEditProfile') {
      revokePendingBlobUrl();
    }
    if (typeof origCloseModal === 'function') {
      origCloseModal(modalId);
    } else {
      const m = document.getElementById(modalId);
      if (m) m.classList.remove('open');
    }
  };

  // Expose globals expected by HTML & app.js
  window.openAuthModal = openAuthModal;
  window.toggleAuthMode = toggleAuthMode;
  window.submitAuth = submitAuth;
  window.logoutUser = logoutUser;
  window.toggleUserMenu = toggleUserMenu;
  window.updateProfileUI = updateProfileUI;
  window.openEditProfileModal = openEditProfileModal;
  window.saveProfileEdit = saveProfileEdit;
  window.removeProfileAvatar = removeProfileAvatar;
  window.openChangePasswordModal = openChangePasswordModal;
  window.submitPasswordChange = submitPasswordChange;
  window.openDeleteAccountModal = openDeleteAccountModal;
  window.submitDeleteAccount = submitDeleteAccount;
  window.initAccounts = initAccounts;

  window.SonoraAccounts = {
    init: initAccounts,
    DEFAULT_AVATAR_URL,
    getSafeAvatarUrl,
    createGuestUser,
    isValidPasswordRules
  };
})();
