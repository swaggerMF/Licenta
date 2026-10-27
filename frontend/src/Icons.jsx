import React from 'react';

const icon = { viewBox: '0 0 20 20', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };

export const ChevronLeft = () => <svg {...icon}><path d="m12 5-5 5 5 5" /></svg>;
export const ChevronRight = () => <svg {...icon}><path d="m8 5 5 5-5 5" /></svg>;
export const Close = () => <svg {...icon}><path d="m5 5 10 10M15 5 5 15" /></svg>;
