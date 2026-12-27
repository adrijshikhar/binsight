import { Skeleton } from './ui/skeleton'

export function LoadingBlock({ children }: { children: string }) {
  return (
    <div className="loading-block" role="status">
      <span className="sr-only">{children}</span>
      <Skeleton aria-hidden="true" />
      <Skeleton aria-hidden="true" />
      <Skeleton aria-hidden="true" />
    </div>
  )
}
