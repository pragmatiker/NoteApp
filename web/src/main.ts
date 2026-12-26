import { mount } from 'svelte';
import './app.css';
import App from './ui/App.svelte';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register('/sw.js');
}

mount(App, { target: document.getElementById('app')! });
