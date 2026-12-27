// shadcn/ui Base Nova Accordion with Animate UI handling panel transitions.
import { Accordion as Primitive } from '@animate-ui/react/primitives/base-ui/accordion';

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
  return (
    <Primitive.Panel data-slot="accordion-content" {...props}>
      <p className="faq-answer">{children}</p>
    </Primitive.Panel>
  );
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent };
