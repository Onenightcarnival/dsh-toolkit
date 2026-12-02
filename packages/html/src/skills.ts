/** Bundled HTML skills: Markdown files with `name` and `description` frontmatter. */
import prototype from './skills/html-prototype.md'
import report from './skills/html-report.md'
import slides from './skills/html-slides.md'
import { parseSkill, type BundledSkill } from './skill-format.ts'

/** Skills registered by the host half, in catalog order. */
export const SKILLS: readonly BundledSkill[] = [prototype, slides, report].map(parseSkill)
