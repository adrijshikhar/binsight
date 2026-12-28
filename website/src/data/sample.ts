import events from './sample-events.json';

const findings: Record<number, [string, string]> = {
  234: ['Low', 'CREATE DATABASE…'],
  463: ['Low', 'CREATE TABLE types_all…'],
  4984: ['Medium', 'ALTER TABLE types_all…'],
  5212: ['High', 'TRUNCATE TABLE types_all'],
};

export const sample = events.map(([offset, size, name]) => {
  const position = Number(offset);
  const type = String(name);
  const bytes = Number(size);
  const [risk, label] = findings[position] ?? ['', type];
  const metadata = [position, ...(risk ? [type] : []), bytes + ' B'].join(' · ');
  const description = [risk, label, 'Position ' + metadata].filter(Boolean).join(', ');
  return { position, bytes, type, risk, label, metadata, description };
});

export const initialIndex = sample.findIndex((event) => event.position === 5212);
export const barWidth = 20;
export const markerX = (i: number) => `${(100 * (i + 0.5)) / sample.length}%`;
