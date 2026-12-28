import { barWidth, initialIndex, markerX, sample } from '../data/sample';
import { setupByteStream } from './byteStream';

export function setupChart(stage: HTMLElement) {
  const card = stage.querySelector<HTMLElement>('.sample-card')!;
  const plot = card.querySelector<HTMLElement>('.plot')!;
  const steppers = card.querySelector<HTMLElement>('.steppers')!;
  const [prev, next] = steppers.querySelectorAll('button');
  const level = card.querySelector('#level')!;
  const statement = card.querySelector('#statement')!;
  const metadata = card.querySelector('.metadata')!;
  const band = plot.querySelector('#band')!;
  const guide = plot.querySelector('#guide')!;
  const pin = plot.querySelector('#pin')!;
  const dot = plot.querySelector('#dot')!;
  const ticks = plot.querySelectorAll('.ticks span');
  const last = sample.length - 1;
  let selected = initialIndex;
  let displayed = initialIndex;

  plot.setAttribute('role', 'slider');
  plot.setAttribute('aria-valuemin', '1');
  plot.setAttribute('aria-valuemax', String(sample.length));
  plot.tabIndex = 0;
  steppers.hidden = false;

  function show(i: number) {
    displayed = i;
    const { position, risk, label, metadata: details, description } = sample[i];
    card.dataset.risk = risk;
    level.textContent = risk ? risk + ' severity' : '';
    statement.textContent = label;
    metadata.textContent = details;
    band.setAttribute('x', String(i * barWidth));
    guide.setAttribute('d', `M${(i + 0.5) * barWidth} 0V700`);
    pin.setAttribute('x', markerX(i));
    dot.setAttribute('cx', markerX(i));
    ticks.forEach((tick) => tick.classList.toggle('selected', tick.textContent === String(position)));
    plot.setAttribute('aria-valuenow', String(i + 1));
    plot.setAttribute('aria-valuetext', description);
    highlight?.(i);
  }

  function select(i: number) {
    selected = Math.max(0, Math.min(i, last));
    const focused = document.activeElement;
    prev.disabled = selected === 0;
    next.disabled = selected === last;
    show(selected);
    if (focused === prev && prev.disabled) next.focus();
    if (focused === next && next.disabled) prev.focus();
  }

  function indexAt(event: MouseEvent) {
    const { left, width } = plot.getBoundingClientRect();
    return Math.min(last, Math.max(0, Math.floor(((event.clientX - left) / width) * sample.length)));
  }

  plot.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const index = indexAt(event);
    if (index !== displayed) show(index);
  });
  plot.addEventListener('pointerleave', () => show(selected));
  plot.addEventListener('click', (event) => select(event.detail ? indexAt(event) : displayed));
  plot.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        select(displayed + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        select(displayed - 1);
        break;
      case 'Home':
        select(0);
        break;
      case 'End':
        select(last);
        break;
      case 'Enter':
      case ' ':
        select(displayed);
        break;
      case 'Escape':
        show(selected);
        break;
      default:
        return;
    }
    event.preventDefault();
  });
  prev.addEventListener('click', () => select(selected - 1));
  next.addEventListener('click', () => select(selected + 1));

  const highlight = setupByteStream(stage, plot);
  select(initialIndex);
}
