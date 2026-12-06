/** Settings and the real model picker share a native bridge fixture; no inference is sent. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AgentsSection } from '../../../packages/promptcut/studio/ui/src/components/settings/AgentsSection';
import { ModelPopover } from '../chat/src/components/ModelPopover';
import '../shell/shell.css';
import '../chat/src/chat.css';

createRoot(document.getElementById('root')!).render(
  <div style={{ padding: 24, maxWidth: 900 }}>
    <AgentsSection />
    <div className="pc-chat mt-6" data-model-picker><ModelPopover agent="promptcut" /></div>
    <div id="pc-chat-layer" className="pc-chat" />
  </div>,
);
