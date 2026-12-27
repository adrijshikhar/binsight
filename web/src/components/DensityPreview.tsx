import { Search } from 'lucide-react'
import type { DensityPreference } from '../lib/colorScheme'
import { buttonVariants } from './ui/button'

export function DensityPreview({ density }: { density: DensityPreference }) {
  return (
    <figure className="density-preview" aria-label="Event layout preview" data-layout={density}>
      <div className="density-preview-context">
        <span>
          mysql-bin.000042{' '}
          <span className="density-preview-ready">
            <i />
            Ready
          </span>
        </span>
        <div className="density-preview-tools" aria-hidden="true">
          <span className={buttonVariants({ variant: 'outline' })}>
            <Search /> Search
          </span>
          <span className={buttonVariants({ variant: 'outline' })}>Filters</span>
        </div>
      </div>
      <div className="density-preview-row">
        <span>1024</span>
        <span className="data-meta density-preview-query">Query</span>
        <span>BEGIN</span>
      </div>
      <div className="density-preview-row">
        <span>1152</span>
        <span className="data-meta density-preview-insert">Write rows</span>
        <span>orders</span>
      </div>
    </figure>
  )
}
