import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cn } from 'cn';
import { type ButtonVariantProps, buttonVariants } from './button-variants.js';

export type ButtonProps = ButtonPrimitive.Props & ButtonVariantProps;

export function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}
