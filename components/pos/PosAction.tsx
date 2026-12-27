import { Button, ButtonProps } from '@/components/ui/Button';
import { clx } from '@/utils/clx';

type PosActionProps = ButtonProps & { tone?: 'primary' | 'secondary' | 'danger' };

export function PosAction({
  tone = 'primary',
  className,
  textClassName,
  disabled,
  isPending,
  ...props
}: PosActionProps) {
  const inactive = disabled || isPending;

  return (
    <Button
      {...props}
      variant={tone === 'primary' ? 'solid' : 'outline'}
      disabled={disabled}
      isPending={isPending}
      className={clx(
        'min-h-12 rounded-xl px-4 py-3',
        inactive
          ? 'border-pos-border bg-pos-canvas'
          : tone === 'primary'
            ? 'bg-pos-primary'
            : 'border-pos-border bg-white',
        className,
      )}
      textClassName={clx(
        'text-base font-semibold',
        inactive ? 'text-pos-muted' : tone === 'primary' ? 'text-white' : tone === 'danger' ? 'text-pos-danger' : 'text-pos-ink',
        textClassName,
      )}
    />
  );
}
