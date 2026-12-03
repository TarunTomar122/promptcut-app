/**
 * The chat, mounted in Studio's page (apps/desktop/shell): its column beside Studio, under the top bar. The theme is
 * the page's (`<html data-theme>`, Studio's), so there is nothing to follow; the language is Studio's too, and the
 * chat's own words follow it.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { app } from './app-bridge';

export async function mountChat(root: HTMLElement) {
  const hello = await app.hello();
  createRoot(root).render(
    <StrictMode><App initialProject={hello.project} initialSelection={hello.selection} initialFfmpeg={hello.ffmpeg} /></StrictMode>,
  );
}
