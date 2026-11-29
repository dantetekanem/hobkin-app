export type WorldProjects = readonly { slug: string; state: string }[]

export function worldSlugs(projects?: WorldProjects): Set<string> {
  return new Set(projects?.filter(project => project.state === 'chosen' && project.slug).map(project => project.slug))
}

export const worldAvailable = (projects?: WorldProjects) => worldSlugs(projects).size >= 3
