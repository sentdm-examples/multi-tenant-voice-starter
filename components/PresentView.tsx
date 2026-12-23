'use client';

import { useEffect, useState } from 'react';

// The presentation view is for screenshots and the demo recording: `?view=present` on any address of the console. It keeps the page as it is,
// hides the identifiers that only matter to a developer (sender profile, agent id, callback address), makes the header solid, and puts one
// quiet line below the page that says what the screens run on. The choice is kept for the browser tab, so a click inside the console keeps it.
const NOTICE = 'Runs on a local stand in for Sent. Set SENT_DM_API_KEY to use your account.';

export function PresentView() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('view');
    if (asked === 'present') window.sessionStorage.setItem('view', 'present');
    if (asked === 'default') window.sessionStorage.removeItem('view');
    const present = window.sessionStorage.getItem('view') === 'present';
    document.documentElement.dataset.view = present ? 'present' : '';
    setOn(present);
  }, []);
  return on ? <p className="present-note">{NOTICE}</p> : null;
}
