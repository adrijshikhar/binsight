// shadcn/ui Base Nova Button, using the product site's sizes and colors.
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';

const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-lg border font-bold select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground hover:bg-primary-hover',
        outline: 'border-input bg-card text-foreground hover:border-muted-foreground hover:bg-secondary',
        ghost: 'border-transparent text-foreground hover:border-border hover:bg-secondary',
        inverse: 'border-transparent bg-foreground text-primary-foreground hover:bg-primary',
      },
      size: {
        default: 'min-h-[46px] gap-[13px] px-4 text-base max-[961px]:gap-2 max-[961px]:px-3 max-[961px]:text-sm max-[388px]:gap-[5px] max-[388px]:px-2',
        sm: 'min-h-10 gap-2.5 px-3 text-sm no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-safe:transition-colors',
        icon: 'size-10 rounded-md',
        play: 'min-h-[50px] gap-2.5 rounded-full px-[18px] text-base max-[556px]:min-h-11 max-[556px]:gap-1.5 max-[556px]:px-3 max-[556px]:text-sm',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

function Button({ className, variant, size, ...props }:
  Omit<ButtonPrimitive.Props, 'className'> & VariantProps<typeof buttonVariants> & { className?: string }) {
  return <ButtonPrimitive data-slot="button" className={buttonVariants({ variant, size, className })} {...props} />;
}

export { Button, buttonVariants };
