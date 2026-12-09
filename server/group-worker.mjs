// Groups near-identical slides in a worker thread: comparing every pair takes a while with many
// slides, and the web app and MCP must keep answering meanwhile.
import { parentPort, workerData } from 'node:worker_threads';
import { groupSlides } from './similarity.mjs';

const groups = groupSlides(workerData.slides, workerData.options);
parentPort.postMessage([...groups].map(([id, g]) => [id, g.group, g.size]));
