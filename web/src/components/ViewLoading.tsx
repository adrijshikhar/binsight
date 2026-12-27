import { Skeleton } from '@/components/ui/skeleton'

export default function ViewLoading({ label }: { label: string }) {
  return (
    <div className="p-4" role="status">
      <span>{label}</span>
      <div aria-hidden="true" className="flex flex-col gap-2 mt-3">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    </div>
  )
}
