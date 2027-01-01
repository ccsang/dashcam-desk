import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {Dashboard} from '../components/dashboard';
import '../app/globals.css';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:ring-2 focus:ring-ring focus:outline-none"
    >
      跳至主要内容
    </a>
    <Dashboard />
  </React.StrictMode>,
);
