import './style.css';
import { Game } from './game/Game';

declare global {
  interface Window {
    __GAME__?: Game;
    __GAME_READY__?: boolean;
    __GAME_ERROR__?: string;
  }
}

function createOverlay(id: string, innerHtml: string): HTMLDivElement {
  const el = document.createElement('div');
  el.id = id;
  el.innerHTML = innerHtml;
  document.body.appendChild(el);
  return el;
}

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) throw new Error('Missing #app container element.');

  const loading = createOverlay(
    'loading-overlay',
    `<h1>Little Lights</h1>
     <p>Milestone 01 — Playable Game Foundation</p>
     <p id="loading-status">Initializing physics &amp; loading Sky Kid rigs…</p>`,
  );
  const errorOverlay = createOverlay('error-overlay', `<h2>Failed to start Little Lights</h2><pre></pre>`);

  try {
    const game = await Game.create(app);
    window.__GAME__ = game;
    window.__GAME_READY__ = true;
    loading.classList.add('done');
    game.start();
  } catch (err) {
    const message = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
    console.error('Little Lights bootstrap failed:', err);
    window.__GAME_ERROR__ = message;
    loading.classList.add('done');
    errorOverlay.querySelector('pre')!.textContent = message;
    errorOverlay.classList.add('visible');
  }
}

void bootstrap();
