'use client';

export const PrintButton = () => (
  <button type="button" className="btn btn-quiet" onClick={() => window.print()}>
    Print or save
  </button>
);
