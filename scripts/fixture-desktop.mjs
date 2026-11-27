import { app } from 'electron';
import { dirname, join } from 'node:path';
import { configureDesktop, startDesktop } from '../dist/desktop/main/desktop.mjs';
import { createDemo } from './demo-sources.mjs';

const { configs } = createDemo();
configureDesktop(join(dirname(configs[0].root), 'workspace'));
void startDesktop({ fixtureSources: configs }).catch(() => {
  console.error('Could not launch synthetic workspace');
  app.exit(1);
});
