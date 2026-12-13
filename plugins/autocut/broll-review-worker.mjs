// Drawing a sheet includes synchronous media probes. Keep them off Studio's
// request loop. The timeline is the snapshot that was actually committed.
import { parentPort, workerData } from 'node:worker_threads';
import { library } from 'promptcut/plugin-server';
import { previewBroll } from './broll.mjs';

const { root, times, timeline } = workerData;
parentPort.postMessage(await previewBroll(root, await library('film'), times, timeline));
