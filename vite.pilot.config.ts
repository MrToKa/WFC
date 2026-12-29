import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';

export default defineConfig({
  root: 'src/pilot',
  publicDir: false,
  envDir: false,
  plugins: [react()],
  build: { outDir: '../../pilot/dist', emptyOutDir: true },
});
