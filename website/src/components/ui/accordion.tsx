// shadcn/ui Base Nova Accordion with Animate UI handling panel transitions.
import { Accordion as Primitive } from '@animate-ui/react/primitives/base-ui/accordion';
import { useShouldReduceMotion } from '@animate-ui/react/utils/motion';

function Accordion(props: Primitive.Root.Props) {
  return <Primitive.Root data-slot="accordion" className="flex w-full min-w-0 flex-col" {...props} />;
}

function AccordionItem(props: Primitive.Item.Props) {
  return <Primitive.Item data-slot="accordion-item" className="border-b border-border" {...props} />;
}

function AccordionTrigger({ children, ...props }: Primitive.Trigger.Props) {
  return (
    <Primitive.Header className="flex">
      <Primitive.Trigger data-slot="accordion-trigger" className="faq-trigger" {...props}>
        {children}
        <span aria-hidden="true" />
      </Primitive.Trigger>
    </Primitive.Header>
  );
}

function AccordionContent({ children, ...props }: Primitive.Panel.Props) {
  // Animate UI still fades and blurs panels when it skips the height transition.
  const instant = useShouldReduceMotion() ? { duration: 0 } : undefined;
  return (
    <Primitive.Panel
      data-slot="accordion-content"
      {...props}
      transition={instant ?? props.transition}
      exitTransition={instant ?? props.exitTransition}
    >
      <p className="faq-answer">{children}</p>
    </Primitive.Panel>
  );
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };
