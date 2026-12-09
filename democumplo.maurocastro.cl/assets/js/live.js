/* =============================================================================
 * Panel "En vivo": enciende y apaga staging en AWS a través de /api/demo.php.
 * Toda validación real ocurre en el servidor; aquí solo se refleja su respuesta.
 * ========================================================================== */
(() => {
  'use strict';

  const API = 'api/demo.php';
  const $ = (s) => document.querySelector(s);
  const reduceMotion = document.documentElement.classList.contains('reduce-motion');
  const anim = (fn) => (!reduceMotion && window.gsap ? fn() : null);

  const STATE_TEXT = {
    loading: 'Consultando AWS…',
    off: 'Apagado · sin costo por hora',
    deploying: 'Desplegando en AWS…',
    online: 'En línea en AWS',
    destroying: 'Eliminando recursos…',
    partial: 'Recursos parciales en AWS',
    error: 'No se pudo consultar el estado',
  };

  // Etapas esperadas antes de que GitHub informe los pasos reales.
  const PLANNED = {
    up: ['Solicitud enviada', 'Preparar código', 'Compilar infraestructura', 'Credenciales AWS por OIDC', 'Instalar Pulumi', 'Seleccionar imagen publicada', 'Desplegar en AWS', 'Verificar la API publicada'],
    down: ['Solicitud enviada', 'Preparar código', 'Compilar infraestructura', 'Credenciales AWS por OIDC', 'Instalar Pulumi', 'Eliminar recursos de AWS'],
  };
  const STAGE_LABEL = {
    'Preparar código': 'Clonar repositorio',
    'Preparar Node 24': 'Preparar Node 24',
    'Compilar infraestructura': 'Compilar Pulumi (TypeScript)',
    'Credenciales AWS por OIDC': 'OIDC → rol temporal en AWS',
    'Instalar Pulumi': 'Instalar Pulumi CLI',
    'Seleccionar imagen publicada': 'Elegir imagen en ECR',
    'Desplegar en AWS': 'pulumi up (VPC, ALB, ECS)',
    'Verificar la API publicada': 'Smoke test contra el ALB',
    'Eliminar recursos de AWS': 'pulumi destroy',
  };

  const el = {
    live: $('#live'),
    status: $('#live-status'),
    stateText: $('#live-state-text'),
    resources: $('#live-resources'),
    timer: $('#live-timer'),
    runLink: $('#live-run-link'),
    up: $('#btn-up'),
    down: $('#btn-down'),
    stages: $('#live-stages'),
    log: $('#live-log'),
    result: $('#live-result'),
    url: $('#live-url'),
    hello: $('#live-hello'),
    health: $('#live-health'),
    msg: $('#live-msg'),
    pinModal: $('#pin-modal'),
    pinForm: $('#pin-form'),
    pinInput: $('#pin-input'),
    pinTitle: $('#pin-title'),
    pinDesc: $('#pin-desc'),
    pinError: $('#pin-error'),
    pinSubmit: $('#pin-submit'),
  };

  let last = null; // último estado recibido
  let after = ''; // token de continuación de eventos de Pulumi
  let updateId = ''; // actualización de Pulumi que se está siguiendo
  let seenKeys = new Map(); // urn → línea "pendiente" para marcarla como lista
  let pendingOp = null; // operación solicitada que aún no aparece en GitHub
  let pendingAt = 0;
  let pollTimer = null;
  let tickTimer = null;
  let lastRunId = null;

  /* ------------------------------------------------------------------ Terminal */
  function now() {
    return new Date().toLocaleTimeString('es-CL', { hour12: false });
  }
  function logLine(text, kind = 'info', key = null) {
    if (key && kind === 'done' && seenKeys.has(key)) {
      const line = seenKeys.get(key);
      line.className = 'term__line term__line--done';
      line.lastChild.textContent = text;
      anim(() => gsap.fromTo(line, { backgroundColor: 'rgba(52,211,153,.18)' }, { backgroundColor: 'rgba(52,211,153,0)', duration: 1.2 }));
      return;
    }
    const p = document.createElement('p');
    p.className = `term__line term__line--${kind}`;
    const t = document.createElement('time');
    t.textContent = now();
    p.append(t, document.createTextNode(text));
    el.log.appendChild(p);
    if (key && kind === 'pending') seenKeys.set(key, p);
    anim(() => gsap.from(p, { x: -12, opacity: 0, duration: 0.35, ease: 'power2.out' }));
    el.log.scrollTop = el.log.scrollHeight;
  }
  function resetTerminal(op) {
    el.log.innerHTML = '';
    seenKeys = new Map();
    after = '';
    updateId = '';
    logLine(op === 'up' ? '$ demo-control up · desplegando staging' : '$ demo-control down · eliminando staging', 'muted');
  }

  /* ------------------------------------------------------------------ Etapas */
  function renderStages(op, steps, requested) {
    const names = steps?.length ? steps.map((s) => s.name) : PLANNED[op];
    const byName = new Map((steps || []).map((s) => [s.name, s]));
    el.stages.innerHTML = '';
    names.forEach((name, i) => {
      let s = 'queued';
      if (name === 'Solicitud enviada') s = requested ? 'completed' : 'in_progress';
      const st = byName.get(name);
      if (st) s = st.conclusion === 'failure' ? 'failure' : st.status === 'completed' ? 'completed' : st.status;
      const li = document.createElement('li');
      li.className = 'stage';
      li.dataset.s = s;
      li.innerHTML = '<span class="stage__icon"></span><span></span>';
      li.lastChild.textContent = STAGE_LABEL[name] ?? name;
      el.stages.appendChild(li);
      if (i === 0 && !steps?.length) anim(() => gsap.from(el.stages.children, { x: -16, opacity: 0, stagger: 0.05, duration: 0.4 }));
    });
  }

  /* ------------------------------------------------------------------ Estado */
  function setState(state) {
    el.status.dataset.state = state;
    el.stateText.textContent = STATE_TEXT[state] ?? state;
    el.live.dataset.busy = String(state === 'deploying' || state === 'destroying' || pendingOp !== null);
  }

  function startTimer(fromIso) {
    clearInterval(tickTimer);
    const start = fromIso ? new Date(fromIso).getTime() : Date.now();
    el.timer.hidden = false;
    const tick = () => {
      const s = Math.max(0, Math.floor((Date.now() - start) / 1000));
      el.timer.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };
    tick();
    tickTimer = setInterval(tick, 1000);
  }
  function stopTimer() {
    clearInterval(tickTimer);
  }

  function showResult(url) {
    const wasHidden = el.result.hidden;
    el.url.href = url;
    el.url.textContent = url;
    el.hello.href = `${url}/hello`;
    el.health.href = `${url}/health`;
    el.result.hidden = false;
    if (wasHidden) {
      anim(() => {
        gsap.from(el.result, { height: 0, opacity: 0, duration: 0.7, ease: 'expo.out', clearProps: 'height,opacity' });
        gsap.from(el.url, { scale: 0.6, opacity: 0, duration: 0.9, delay: 0.2, ease: 'back.out(2)', clearProps: 'transform,opacity' });
        gsap.from('.live__result-actions .btn', { y: 14, opacity: 0, stagger: 0.08, delay: 0.5, clearProps: 'transform,opacity' });
      });
    }
  }

  async function refresh() {
    try {
      const res = await fetch(`${API}?op=status&after=${encodeURIComponent(after)}&update=${encodeURIComponent(updateId)}`, { cache: 'no-store' });
      const s = await res.json();
      if (!res.ok) throw new Error(s.error || `HTTP ${res.status}`);
      apply(s);
    } catch (err) {
      setState('error');
      el.msg.dataset.tone = 'error';
      el.msg.textContent = err.message;
    } finally {
      schedule();
    }
  }

  function apply(s) {
    const run = s.run;
    const busy = s.state === 'deploying' || s.state === 'destroying';

    // La solicitud ya aparece en GitHub: deja de estar "pendiente".
    if (pendingOp && busy) pendingOp = null;
    // Salvaguarda: si GitHub no registra la ejecución en 2 minutos, se informa.
    if (pendingOp && Date.now() - pendingAt > 120000) {
      pendingOp = null;
      stopTimer();
      logLine('GitHub no registró la ejecución. Revisa el workflow demo-control en Actions.', 'error');
    }
    // Nueva ejecución detectada (p. ej. al recargar a mitad de un despliegue).
    if (busy && run && run.url !== lastRunId) {
      lastRunId = run.url;
      if (!el.log.dataset.op) resetTerminal(run.action);
      el.log.dataset.op = run.action;
      logLine(`Ejecución en GitHub Actions iniciada (${run.action})`, 'info');
    }

    setState(pendingOp ? (pendingOp === 'up' ? 'deploying' : 'destroying') : s.state);
    el.resources.textContent = s.resources;
    anim(() => gsap.fromTo(el.resources, { scale: 1.25 }, { scale: 1, duration: 0.4 }));

    if (run) {
      el.runLink.href = run.url;
      el.runLink.hidden = false;
    }

    if (busy && run) {
      startTimer(run.startedAt);
      renderStages(run.action, run.steps, true);
    } else if (pendingOp) {
      renderStages(pendingOp, null, false);
    } else {
      stopTimer();
      if (run && last && (last.state === 'deploying' || last.state === 'destroying')) {
        renderStages(run.action, run.steps, true);
        const ok = run.conclusion === 'success';
        logLine(ok ? (run.action === 'up' ? 'Despliegue completado: la API responde en AWS' : 'Recursos eliminados: costo por hora en cero') : `La ejecución terminó con estado: ${run.conclusion}`, ok ? 'summary' : 'error');
      } else if (!el.stages.children.length) {
        renderStages(s.state === 'online' || s.state === 'partial' ? 'down' : 'up', [], false);
        el.stages.querySelectorAll('.stage').forEach((li) => (li.dataset.s = 'queued'));
      }
    }

    // Si Pulumi empezó otra actualización, se reinicia el seguimiento de eventos.
    if (s.update && s.update !== updateId) {
      updateId = s.update;
      logLine(busy && run?.action === 'down' ? 'Pulumi calculando qué eliminar…' : 'Pulumi aplicando la infraestructura…', 'info');
    }
    (s.logs || []).forEach((l) => logLine(l.text, l.kind, l.key || null));
    after = s.after || after;

    if (s.state === 'online' && s.url) {
      showResult(s.url);
      if (s.healthy === false) {
        el.msg.dataset.tone = 'error';
        el.msg.textContent = 'El ALB existe, pero /health aún no responde: las tareas pueden estar arrancando.';
      }
    } else {
      el.result.hidden = true;
    }

    el.up.disabled = !s.canStart || pendingOp !== null;
    el.down.disabled = !s.canStop || pendingOp !== null;
    if (!pendingOp && !(s.state === 'online' && s.healthy === false)) {
      el.msg.textContent = '';
      el.msg.dataset.tone = '';
    }
    last = s;
  }

  function schedule() {
    clearTimeout(pollTimer);
    const busy = pendingOp || (last && (last.state === 'deploying' || last.state === 'destroying'));
    pollTimer = setTimeout(refresh, busy ? 3000 : 15000);
  }

  /* ------------------------------------------------------------------ PIN y acciones */
  let pinOp = null;
  function askPin(op) {
    pinOp = op;
    el.pinTitle.textContent = op === 'up' ? 'Desplegar en AWS' : 'Detener y eliminar';
    el.pinDesc.textContent = op === 'up'
      ? 'Crea ~44 recursos en AWS (≈ 5–8 min). Costo aproximado: 0,07 USD por hora mientras esté encendido.'
      : 'Elimina todos los recursos de staging en AWS. El costo por hora vuelve a cero.';
    el.pinError.textContent = '';
    el.pinInput.value = '';
    el.pinModal.hidden = false;
    el.pinInput.focus();
    anim(() => gsap.from('#pin-form', { y: 30, scale: 0.96, opacity: 0, duration: 0.45, ease: 'expo.out', clearProps: 'transform,opacity' }));
  }
  function closePin() {
    el.pinModal.hidden = true;
    pinOp = null;
  }

  async function submitPin(e) {
    e.preventDefault();
    const pin = el.pinInput.value.trim();
    if (!pin) return;
    el.pinSubmit.disabled = true;
    el.pinError.textContent = '';
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: pinOp, pin }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        el.pinError.textContent = `${data.error ?? 'PIN incorrecto.'}${data.remaining !== undefined ? ` Intentos restantes: ${data.remaining}.` : ''}`;
        anim(() => gsap.fromTo('#pin-form', { x: -10 }, { x: 0, duration: 0.5, ease: 'elastic.out(1, 0.3)', clearProps: 'transform' }));
        return;
      }
      if (!res.ok) {
        // 409: el servidor detectó que ya corre (o no hay nada que detener).
        closePin();
        el.msg.dataset.tone = 'error';
        el.msg.textContent = data.error ?? `Error HTTP ${res.status}`;
        refresh();
        return;
      }
      const op = pinOp;
      closePin();
      pendingOp = op;
      pendingAt = Date.now();
      lastRunId = null;
      el.log.dataset.op = op;
      resetTerminal(op);
      logLine('Solicitud aceptada: PIN válido y sin operaciones en curso', 'info');
      logLine('Disparando workflow demo-control en GitHub Actions…', 'pending', 'dispatch');
      el.result.hidden = true;
      startTimer();
      setState(op === 'up' ? 'deploying' : 'destroying');
      renderStages(op, null, false);
      el.up.disabled = true;
      el.down.disabled = true;
      setTimeout(() => logLine('Workflow en cola en GitHub Actions', 'done', 'dispatch'), 2500);
      schedule();
    } catch (err) {
      el.pinError.textContent = 'No se pudo contactar la API.';
    } finally {
      el.pinSubmit.disabled = false;
    }
  }

  el.up.addEventListener('click', () => askPin('up'));
  el.down.addEventListener('click', () => askPin('down'));
  el.pinForm.addEventListener('submit', submitPin);
  document.querySelectorAll('[data-pin-close]').forEach((b) => b.addEventListener('click', closePin));
  document.addEventListener('keydown', (e) => e.key === 'Escape' && !el.pinModal.hidden && closePin());

  renderStages('up', [], false);
  el.stages.querySelectorAll('.stage').forEach((li) => (li.dataset.s = 'queued'));
  refresh();
})();
