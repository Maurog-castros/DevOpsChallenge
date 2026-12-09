/* =============================================================================
 * Interacción y animaciones de la demo.
 * GSAP + ScrollTrigger para las transiciones; squarechip/timeline para el timeline.
 * ========================================================================== */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // Definido en <head> a partir de localStorage o de prefers-reduced-motion.
  const reduceMotion = document.documentElement.classList.contains('reduce-motion');

  function setupMotionToggle() {
    const btn = $('#motion-toggle');
    btn.setAttribute('aria-pressed', String(!reduceMotion));
    $('#motion-label').textContent = reduceMotion ? 'Animaciones: off' : 'Animaciones: on';
    btn.addEventListener('click', () => {
      localStorage.setItem('motion', reduceMotion ? 'on' : 'off');
      window.location.reload();
    });
  }

  const KIND_COLORS = {
    build: '#7c5cff',
    phase: '#22d3ee',
    deploy: '#34d399',
    fix: '#fbbf24',
    delivery: '#f472b6',
  };

  gsap.registerPlugin(ScrollTrigger);

  /* -------------------------------------------------------------- Hero */
  function renderHero() {
    $('#hero-links').innerHTML = LINKS.map(
      (l, i) =>
        `<a class="btn ${i === 0 ? 'btn--primary' : ''}" href="${l.href}" target="_blank" rel="noopener"><i>${l.icon}</i>${esc(l.label)}</a>`,
    ).join('');
    $('#footer-links').innerHTML = LINKS.map(
      (l) => `<a class="btn" href="${l.href}" target="_blank" rel="noopener">${esc(l.label)}</a>`,
    ).join('');
    $('#stats').innerHTML = STATS.map(
      (s) =>
        `<div class="stat ${s.accent ? 'stat--accent' : ''}"><div class="stat__value" data-count="${s.value}">0</div><div class="stat__label">${esc(s.label)}</div></div>`,
    ).join('');
  }

  function animateHero() {
    const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
    tl.from('.nav', { y: -40, opacity: 0, duration: 1 })
      .from('.hero__title .word', { yPercent: 110, duration: 1.3, stagger: 0.12 }, 0.1)
      .from('.reveal-hero', { y: 24, opacity: 0, duration: 1, stagger: 0.1 }, 0.5)
      .from('#stats .stat', { y: 30, opacity: 0, duration: 0.9, stagger: 0.07 }, 0.8);

    $$('[data-count]').forEach((el) => {
      const target = Number(el.dataset.count);
      const obj = { v: 0 };
      tl.to(obj, { v: target, duration: 1.8, ease: 'power3.out', onUpdate: () => (el.textContent = Math.round(obj.v)) }, 0.9);
    });
  }

  /* -------------------------------------------------------------- Temario */
  function renderPhases() {
    $('#phases').innerHTML = PHASES.map(
      (p) => `
      <article class="phase" data-phase="${p.id}">
        <button class="phase__head" aria-expanded="false" aria-controls="phase-${p.id}">
          <span class="phase__num">${p.num}</span>
          <span class="phase__title">${esc(p.title)}</span>
          <span class="phase__tag">${esc(p.tagline)}</span>
          <span class="phase__icon" aria-hidden="true">＋</span>
        </button>
        <div class="phase__body" id="phase-${p.id}">
          <div class="phase__inner">
            <div><h4>Exigido por el desafío</h4><ul class="checks">${p.required.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
            <div><h4>Extras agregados</h4><ul class="checks checks--extra">${p.extras.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
            <div><h4>Código</h4><div class="files">
              ${p.files.map(([label, path]) => `<a href="${fileUrl(path)}" target="_blank" rel="noopener">${esc(label)}</a>`).join('')}
              <a href="${prUrl(p.pr)}" target="_blank" rel="noopener">PR #${p.pr} →</a>
            </div></div>
          </div>
        </div>
      </article>`,
    ).join('');

    $$('.phase__head').forEach((btn) =>
      btn.addEventListener('click', () => {
        const card = btn.closest('.phase');
        const body = $('.phase__body', card);
        const open = !card.classList.contains('is-open');
        card.classList.toggle('is-open', open);
        btn.setAttribute('aria-expanded', String(open));
        gsap.to(body, { height: open ? 'auto' : 0, duration: reduceMotion ? 0 : 0.6, ease: 'expo.inOut' });
        if (open && !reduceMotion) {
          gsap.from($$('.checks li, .files a', card), { x: -14, opacity: 0, stagger: 0.035, duration: 0.5, delay: 0.15, ease: 'power3.out' });
        }
      }),
    );
  }

  /* -------------------------------------------------------------- Arquitectura */
  /* Un pulso de luz recorre cada conector que toca el nodo seleccionado. */
  function pulseWires(nodeId) {
    if (reduceMotion) return;
    $$(`.wire[data-a="${nodeId}"], .wire[data-b="${nodeId}"]`).forEach((wire) => {
      const vertical = wire.classList.contains('wire--v') || getComputedStyle(wire).width === '2px';
      const fromEnd = wire.dataset.b === nodeId; // el pulso viaja hacia el nodo seleccionado
      const dot = document.createElement('span');
      dot.className = 'wire__pulse';
      wire.appendChild(dot);
      const prop = vertical ? 'top' : 'left';
      gsap.fromTo(
        dot,
        { [prop]: fromEnd ? '0%' : '100%', scale: 0.4, opacity: 0 },
        {
          [prop]: fromEnd ? '100%' : '0%',
          scale: 1,
          opacity: 1,
          duration: 0.7,
          ease: 'power2.inOut',
          onComplete: () => gsap.to(dot, { opacity: 0, scale: 2.2, duration: 0.35, onComplete: () => dot.remove() }),
        },
      );
    });
  }

  /* Entrada del diagrama: los conectores se "dibujan" en orden y los nodos aparecen. */
  function animateArchEntrance() {
    if (reduceMotion) return;
    const nodes = $$('.arch__diagram .node');
    const wires = $$('.arch__diagram .wire');
    gsap.set(nodes, { opacity: 0, scale: 0.85 });
    gsap.set(wires, { scaleX: 0 });
    gsap.set('.arch__diagram .wire--v', { scaleX: 1, scaleY: 0 });
    gsap.set('.arch__detail', { opacity: 0, x: 30 });
    ScrollTrigger.create({
      trigger: '.arch',
      start: 'top 75%',
      once: true,
      onEnter: () => {
        const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
        // Orden del flujo: tráfico de izquierda a derecha, luego logs, luego despliegue.
        const order = ['internet', 'alb', 'ecs', 'nat', 'logs', 'bitbucket', 'oidc', 'ecr'];
        order.forEach((id, i) => {
          const node = $(`.node[data-node="${id}"]`);
          tl.to(node, { opacity: 1, scale: 1, duration: 0.6, ease: 'back.out(1.8)', clearProps: 'transform,opacity' }, i * 0.11);
          const wire = $(`.wire[data-b="${id}"]`);
          if (wire) {
            const v = wire.classList.contains('wire--v');
            tl.to(wire, { [v ? 'scaleY' : 'scaleX']: 1, duration: 0.45, ease: 'power2.out', clearProps: 'transform' }, i * 0.11 - 0.08);
          }
        });
        tl.to('.arch__detail', { opacity: 1, x: 0, duration: 0.8, clearProps: 'transform,opacity' }, 0.5);
      },
    });
  }

  function setupArch() {
    const detail = $('#arch-detail');
    animateArchEntrance();
    $$('.node').forEach((node) =>
      node.addEventListener('click', () => {
        const info = ARCH[node.dataset.node];
        $$('.node').forEach((n) => n.classList.toggle('is-active', n === node));
        pulseWires(node.dataset.node);
        if (!reduceMotion) gsap.fromTo(node, { scale: 0.94 }, { scale: 1, duration: 0.5, ease: 'back.out(3)', clearProps: 'transform' });
        const render = () => {
          const label = node.dataset.lane === 'deploy' ? 'Despliegue' : 'Tráfico';
          detail.innerHTML = `<p class="eyebrow">${label}</p><h3>${esc(info.title)}</h3><p>${esc(info.text)}</p>`;
        };
        if (reduceMotion) return render();
        gsap.timeline()
          .to(detail.children, { y: -10, opacity: 0, duration: 0.18, stagger: 0.03 })
          .add(render)
          .from(() => detail.children, { y: 16, opacity: 0, duration: 0.5, stagger: 0.07, ease: 'expo.out' });
      }),
    );
  }

  /* -------------------------------------------------------------- Decisiones */
  function renderDecisions() {
    const cats = ['Todas', ...new Set(DECISIONS.map((d) => d.cat))];
    $('#chips').innerHTML = cats
      .map((c, i) => `<button class="chip ${i === 0 ? 'is-active' : ''}" role="tab" aria-selected="${i === 0}" data-cat="${esc(c)}">${esc(c)}</button>`)
      .join('');
    $('#decisions').innerHTML = DECISIONS.map(
      (d, i) => `
      <button class="decision" data-index="${i}" data-cat="${esc(d.cat)}">
        <span class="decision__cat">${esc(d.cat)}</span>
        <span class="decision__title">${esc(d.title)}</span>
        <span class="decision__more">Ver argumento <b>${d.commit}</b> →</span>
      </button>`,
    ).join('');

    $$('.chip').forEach((chip) =>
      chip.addEventListener('click', () => {
        $$('.chip').forEach((c) => {
          c.classList.toggle('is-active', c === chip);
          c.setAttribute('aria-selected', String(c === chip));
        });
        const cat = chip.dataset.cat;
        const cards = $$('.decision');
        const show = cards.filter((c) => cat === 'Todas' || c.dataset.cat === cat);
        const hide = cards.filter((c) => !show.includes(c));
        const state = Flip.capture(cards);
        hide.forEach((c) => (c.style.display = 'none'));
        show.forEach((c) => (c.style.display = ''));
        Flip.animate(state, show);
      }),
    );

    $$('.decision').forEach((card) => {
      card.addEventListener('mousemove', (e) => {
        const r = card.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        card.style.setProperty('--mx', `${x}px`);
        card.style.setProperty('--my', `${y}px`);
        if (!reduceMotion) gsap.to(card, { rotateY: ((x / r.width) - 0.5) * 8, rotateX: -((y / r.height) - 0.5) * 8, duration: 0.4, transformPerspective: 800 });
      });
      card.addEventListener('mouseleave', () => gsap.to(card, { rotateX: 0, rotateY: 0, duration: 0.6, ease: 'elastic.out(1, 0.6)' }));
      card.addEventListener('click', (e) => openModal(DECISIONS[Number(card.dataset.index)], e));
    });
  }

  /* Animación mínima tipo FLIP para el filtro (sin plugin adicional). */
  const Flip = {
    capture: (els) => new Map(els.map((el) => [el, el.getBoundingClientRect()])),
    animate(state, shown) {
      if (reduceMotion) return;
      shown.forEach((el) => {
        const before = state.get(el);
        const after = el.getBoundingClientRect();
        if (!before || before.width === 0) {
          gsap.fromTo(el, { opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1, duration: 0.5, ease: 'expo.out' });
          return;
        }
        gsap.fromTo(el, { x: before.left - after.left, y: before.top - after.top }, { x: 0, y: 0, duration: 0.6, ease: 'expo.out' });
      });
    },
  };

  /* -------------------------------------------------------------- Modal */
  let lastFocus = null;
  function openModal(d, evt) {
    const modal = $('#modal');
    const card = $('.modal__card', modal);
    lastFocus = document.activeElement;
    $('#modal-cat').textContent = d.cat;
    $('#modal-title').textContent = d.title;
    $('#modal-body').innerHTML = `
      <div class="modal__block"><h4>Por qué</h4><p>${esc(d.why)}</p></div>
      <div class="modal__block modal__block--alt"><h4>Alternativa descartada</h4><p>${esc(d.alt)}</p></div>
      <a class="commit-link" href="${commitUrl(d.commit)}" target="_blank" rel="noopener">Ver el commit <code>${d.commit}</code> en Bitbucket →</a>`;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    card.focus();
    if (reduceMotion) return;
    const r = card.getBoundingClientRect();
    const x = (evt?.clientX ?? r.left + r.width / 2) - r.left;
    const y = (evt?.clientY ?? r.top + r.height / 2) - r.top;
    gsap.fromTo($('.modal__backdrop', modal), { opacity: 0 }, { opacity: 1, duration: 0.4 });
    gsap.fromTo(card, { clipPath: `circle(0px at ${x}px ${y}px)` }, { clipPath: `circle(150% at ${x}px ${y}px)`, duration: 0.8, ease: 'expo.inOut' });
    gsap.from($$('.modal__cat, .modal__card h3, .modal__block, .commit-link', card), { y: 18, opacity: 0, stagger: 0.07, duration: 0.6, delay: 0.3, ease: 'expo.out' });
  }
  function closeModal() {
    const modal = $('#modal');
    if (modal.hidden) return;
    const done = () => {
      modal.hidden = true;
      document.body.style.overflow = '';
      lastFocus?.focus();
    };
    if (reduceMotion) return done();
    gsap.to($('.modal__card', modal), { scale: 0.96, opacity: 0, duration: 0.25, onComplete: () => { gsap.set($('.modal__card', modal), { clearProps: 'all' }); done(); } });
    gsap.to($('.modal__backdrop', modal), { opacity: 0, duration: 0.25 });
  }
  function setupModal() {
    $$('[data-close]').forEach((el) => el.addEventListener('click', closeModal));
    document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModal());
  }

  /* -------------------------------------------------------------- Timeline */
  function timelineMarkup() {
    const items = MILESTONES.map((m) => {
      const link = m.commit
        ? `<a class="tl-link" href="${commitUrl(m.commit)}" target="_blank" rel="noopener">commit ${m.commit} →</a>`
        : m.pr
          ? `<a class="tl-link" href="${prUrl(m.pr)}" target="_blank" rel="noopener">PR #${m.pr} →</a>`
          : '';
      return `
        <div class="timeline__item" style="--kind:${KIND_COLORS[m.kind]}">
          <div class="timeline__content">
            <div class="tl-date">${esc(m.date)}</div>
            <div class="tl-title">${esc(m.title)}</div>
            <p class="tl-text">${esc(m.text)}</p>
            ${link}
          </div>
        </div>`;
    }).join('');
    return `<div class="timeline"><div class="timeline__wrap"><div class="timeline__items">${items}</div></div></div>`;
  }

  function buildTimeline(mode) {
    const host = $('#timeline-host');
    host.innerHTML = timelineMarkup();
    timeline($$('.timeline', host), {
      mode,
      visibleItems: 4,
      moveItems: 2,
      forceVerticalMode: 820,
      verticalStartPosition: 'right',
      verticalTrigger: '15%',
    });
    if (!reduceMotion) {
      gsap.from($$('.timeline__item', host), { opacity: 0, y: 26, duration: 0.7, stagger: mode === 'horizontal' ? 0.08 : 0.03, ease: 'expo.out', clearProps: 'transform,opacity' });
    }
  }

  function setupTimeline() {
    buildTimeline('horizontal');
    $$('.toggle__btn').forEach((btn) =>
      btn.addEventListener('click', () => {
        if (btn.classList.contains('is-active')) return;
        $$('.toggle__btn').forEach((b) => b.classList.toggle('is-active', b === btn));
        const host = $('#timeline-host');
        if (reduceMotion) return buildTimeline(btn.dataset.mode);
        gsap.to(host, {
          opacity: 0,
          y: 20,
          duration: 0.25,
          onComplete: () => {
            buildTimeline(btn.dataset.mode);
            gsap.fromTo(host, { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.5, ease: 'expo.out' });
            ScrollTrigger.refresh();
          },
        });
      }),
    );
  }

  /* -------------------------------------------------------------- Servicios AWS */
  function renderServices() {
    $('#svc-summary').innerHTML = SERVICE_SUMMARY.map(
      (s) =>
        `<div class="stat ${s.accent ? 'stat--accent' : ''}"><div class="stat__value">${s.prefix ?? ''}<span data-svc-count="${s.value}">${reduceMotion ? s.value : 0}</span></div><div class="stat__label">${esc(s.label)}</div></div>`,
    ).join('');

    const counts = { all: SERVICES.length };
    SERVICES.forEach((s) => (counts[s.group] = (counts[s.group] ?? 0) + 1));
    $('#svc-chips').innerHTML = Object.entries(SERVICE_GROUPS)
      .map(([key, label], i) => `<button class="chip ${i === 0 ? 'is-active' : ''}" role="tab" aria-selected="${i === 0}" data-group="${key}">${esc(label)} <b>${counts[key] ?? 0}</b></button>`)
      .join('');

    $('#services').innerHTML = SERVICES.map(
      (s) => `
      <article class="svc svc--${s.group}" data-group="${s.group}">
        <div class="svc__head">
          <span class="svc__icon" aria-hidden="true">${esc(s.icon)}</span>
          <h3 class="svc__name">${esc(s.name)}</h3>
        </div>
        <p class="svc__what">${esc(s.what)}</p>
        <div class="svc__tags">
          <span class="svc-tag">${esc(SERVICE_GROUPS[s.group])}</span>
          ${s.stack ? `<span class="svc-tag">stack ${esc(s.stack)}</span>` : ''}
          ${s.hourly ? `<span class="svc-tag svc-tag--hourly" title="${esc(s.cost ?? '')}">$ por hora</span>` : ''}
        </div>
        ${s.cost ? `<p class="svc__cost">${esc(s.cost)}</p>` : ''}
      </article>`,
    ).join('');

    $$('#svc-chips .chip').forEach((chip) =>
      chip.addEventListener('click', () => {
        $$('#svc-chips .chip').forEach((c) => {
          c.classList.toggle('is-active', c === chip);
          c.setAttribute('aria-selected', String(c === chip));
        });
        const group = chip.dataset.group;
        const cards = $$('.svc');
        const show = cards.filter((c) => group === 'all' || c.dataset.group === group);
        const state = Flip.capture(cards);
        cards.forEach((c) => (c.style.display = show.includes(c) ? '' : 'none'));
        Flip.animate(state, show);
      }),
    );

    if (reduceMotion) return;
    ScrollTrigger.create({
      trigger: '#svc-summary',
      start: 'top 85%',
      once: true,
      onEnter: () =>
        $$('[data-svc-count]').forEach((el) => {
          const obj = { v: 0 };
          gsap.to(obj, { v: Number(el.dataset.svcCount), duration: 1.6, ease: 'power3.out', onUpdate: () => (el.textContent = Math.round(obj.v)) });
        }),
    });
  }

  /* -------------------------------------------------------------- Lecciones */
  function renderLessons() {
    $('#lessons').innerHTML = LESSONS.map(
      (l, i) => `
      <button class="lesson" aria-pressed="false" aria-label="Lección ${i + 1}: ${esc(l.error)}">
        <div class="lesson__inner">
          <div class="lesson__face lesson__front">
            <span class="eyebrow">Error ${i + 1} de ${LESSONS.length}</span>
            <code class="term">✘ ${esc(l.error)}</code>
            <span class="hint">Clic para ver causa y corrección ↻</span>
          </div>
          <div class="lesson__face lesson__back">
            <h4>Causa</h4><p>${esc(l.cause)}</p>
            <h4>Corrección</h4><p class="fix">${esc(l.fix)}</p>
            <a href="${commitUrl(l.commit)}" target="_blank" rel="noopener">commit ${l.commit} →</a>
          </div>
        </div>
      </button>`,
    ).join('');
    $$('.lesson').forEach((card) =>
      card.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        const flipped = card.classList.toggle('is-flipped');
        card.setAttribute('aria-pressed', String(flipped));
      }),
    );
  }

  /* -------------------------------------------------------------- Scroll y detalles */
  function setupScroll() {
    gsap.to('.progress__bar', { scaleX: 1, ease: 'none', scrollTrigger: { start: 0, end: 'max', scrub: 0.3 } });

    const links = $$('.nav__links a');
    $$('main section[id]').forEach((sec) =>
      ScrollTrigger.create({
        trigger: sec,
        start: 'top 45%',
        end: 'bottom 45%',
        onToggle: (self) => self.isActive && links.forEach((a) => a.classList.toggle('is-active', a.getAttribute('href') === `#${sec.id}`)),
      }),
    );

    if (reduceMotion) return;
    // clearProps: al terminar se eliminan los estilos en línea, así ningún elemento
    // queda con un desplazamiento residual ni interfiere con su hover.
    $$('.section__head').forEach((head) =>
      gsap.from(head.children, { y: 40, opacity: 0, duration: 1, stagger: 0.1, ease: 'expo.out', clearProps: 'transform,opacity', scrollTrigger: { trigger: head, start: 'top 85%' } }),
    );
    [['.phase', '#phases'], ['.decision', '#decisions'], ['.lesson', '#lessons'], ['.svc', '#services'], ['#svc-summary .stat', '#svc-summary']].forEach(([items, trigger]) =>
      gsap.from(items, { y: 50, opacity: 0, duration: 0.9, stagger: 0.06, ease: 'expo.out', clearProps: 'transform,opacity', scrollTrigger: { trigger, start: 'top 82%' } }),
    );

    const glow = $('.glow');
    const gx = gsap.quickTo(glow, 'x', { duration: 0.8, ease: 'power3' });
    const gy = gsap.quickTo(glow, 'y', { duration: 0.8, ease: 'power3' });
    window.addEventListener('pointermove', (e) => { gx(e.clientX); gy(e.clientY); });
  }

  /* -------------------------------------------------------------- Inicio */
  setupMotionToggle();
  renderHero();
  renderPhases();
  setupArch();
  renderDecisions();
  setupModal();
  setupTimeline();
  renderServices();
  renderLessons();
  setupScroll();
  if (!reduceMotion) animateHero();
  else $$('[data-count]').forEach((el) => (el.textContent = el.dataset.count));
})();
