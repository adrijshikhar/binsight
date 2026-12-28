import { useEffect, useRef, useState } from 'react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';

const faqs = [
  [
    "Do I need a running database?",
    "No. Open a local binlog or directory with binsight serve. Keep the original files available because Binsight reads them again for event details and hex inspection.",
  ],
  [
    "How is this different from mysqlbinlog?",
    "Use mysqlbinlog for text output. Binsight adds an indexed view of transactions, row changes and findings. You can also compare both decoders on one event.",
  ],
  [
    "Can I inspect a file larger than 4 GiB?",
    "Yes. Binsight tracks physical byte offsets separately from the 32-bit position in each event header. You can still locate events after that position wraps.",
  ],
  [
    "What data stays on disk?",
    "The data directory holds the index and settings. Streaming adds local binlog copies. Saved replication credentials can be stored in plaintext. Restrict directory access.",
  ],
  [
    "What can trigger a warning?",
    "Binsight flags large or long transactions, rollbacks and schema changes, among other findings. Adjust size, row and duration limits in Settings.",
  ],
];

export default function FaqList() {
  const fallback = useRef<HTMLDivElement>(null);
  const [initial, setInitial] = useState<number[] | null>(null);

  // Preserve answers opened before the animation bundle arrived.
  useEffect(() => {
    // Motion measures the open panel by restoring scrollY. Wait for anchor navigation
    // to settle before replacing the native disclosure controls.
    const list = fallback.current!;
    let timer: number;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Keep the native controls mounted until keyboard focus leaves the list.
        if (list.matches(':focus-within')) return;
        cleanup();
        const items = Array.from(list.querySelectorAll('details'));
        setInitial(items.flatMap((item, i) => item.open ? [i] : []));
      }, 120);
    };
    const cleanup = () => {
      list.removeEventListener('focusout', schedule);
      window.removeEventListener('scroll', schedule);
      window.clearTimeout(timer);
    };
    schedule();
    list.addEventListener('focusout', schedule);
    window.addEventListener('scroll', schedule, { passive: true });
    return cleanup;
  }, []);

  if (!initial) {
    return (
      <div ref={fallback}>
        {faqs.map(([question, answer], index) => (
          <details key={question} open={index === 0} className="border-b border-border">
            <summary className="faq-trigger">{question}<span aria-hidden="true" /></summary>
            <p className="faq-answer">{answer}</p>
          </details>
        ))}
      </div>
    );
  }

  return (
    <Accordion multiple defaultValue={initial}>
      {faqs.map(([question, answer], index) => (
        <AccordionItem key={question} value={index}>
          <AccordionTrigger>{question}</AccordionTrigger>
          <AccordionContent>{answer}</AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}
