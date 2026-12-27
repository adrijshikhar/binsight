import type { ComponentProps } from 'react'
import { Button, type ButtonProps } from './ui/button'

type Action = 'cancel' | 'reindex' | 'restart' | 'retry' | 'keep-editing' | 'save' | 'discard'

export function ActionButton({ action, className, ...props }: ButtonProps & { action: Action }) {
  return <Button className={['action-button', className].filter(Boolean).join(' ')} data-action={action} {...props} />
}

export function ActionFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div className={['action-footer', className].filter(Boolean).join(' ')} {...props} />
}
