import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const gateway = process.env.PLAYER_LAB_GATEWAY_URL || 'https://iptv-provider-gateway.onrender.com';
const token = process.env.PLAYER_LAB_TOKEN || '';
const proxy = rewrite => ({
  target: gateway,
  changeOrigin: true,
  headers: token ? { Authorization: 'Bearer ' + token } : {},
  rewrite,
});

export default defineConfig({
  plugins: [react()],
  preview: {
    allowedHosts: ['jokstream-player-lab-n4v9.onrender.com'],
    proxy: {
      '/api/live/categories': proxy(() => '/lab/api/live/categories'),
      '/api/live/streams': proxy(() => '/lab/api/live/streams'),
      '/stream-segment': proxy(path => '/lab/segment' + path.slice('/stream-segment'.length)),
      '/stream/': proxy(path => '/lab/stream/' + path.slice('/stream/'.length)),
    },
  },
});
