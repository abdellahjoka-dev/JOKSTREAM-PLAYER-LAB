import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const rootElement = document.getElementById('root');

function showStartupError(error) {
  console.error('ZEST_STARTUP_ERROR', error);
  const message = String(error?.stack || error?.message || error || 'Unknown startup error').slice(0, 1800);
  rootElement.innerHTML = '';
  const panel = document.createElement('main');
  panel.style.cssText = 'min-height:100vh;padding:32px 22px;background:#080909;color:#f5f2e9;font:14px/1.6 system-ui,sans-serif';
  const heading = document.createElement('h1');
  heading.textContent = 'ZEST LIVE';
  heading.style.cssText = 'color:#e7bd58;letter-spacing:4px';
  const title = document.createElement('h2');
  title.textContent = 'The page could not start';
  const detail = document.createElement('pre');
  detail.textContent = message;
  detail.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;color:#f2c5a5;background:#171311;padding:14px;border:1px solid #6b4030;border-radius:8px';
  const note = document.createElement('p');
  note.textContent = 'This diagnostic is temporary. Refresh the page after the service update.';
  panel.append(heading, title, detail, note);
  rootElement.append(panel);
}

class StartupBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error('ZEST_RENDER_ERROR', error); }
  render() {
    if (this.state.error) {
      return <main style={{minHeight:'100vh',padding:'32px 22px',background:'#080909',color:'#f5f2e9',fontFamily:'system-ui'}}>
        <h1 style={{color:'#e7bd58',letterSpacing:4}}>ZEST LIVE</h1>
        <h2>The interface encountered an error</h2>
        <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',color:'#f2c5a5',background:'#171311',padding:14,border:'1px solid #6b4030',borderRadius:8}}>{String(this.state.error?.stack || this.state.error)}</pre>
      </main>;
    }
    return this.props.children;
  }
}

if (rootElement) {
  rootElement.innerHTML = '<main style="min-height:100vh;padding:32px 22px;background:#080909;color:#e7bd58;font:700 20px system-ui;letter-spacing:4px">ZEST LIVE <span style="display:block;margin-top:12px;color:#aaa;font:13px system-ui;letter-spacing:0">Starting live experience…</span></main>';
  import('./App.jsx')
    .then(({ default: App }) => createRoot(rootElement).render(<StartupBoundary><App /></StartupBoundary>))
    .catch(showStartupError);
}
