export type ProjectCategoryId = 'api' | 'integration' | 'automation' | 'web';

export interface ProjectCategory {
  readonly id: ProjectCategoryId;
  readonly label: string;
}

export interface ProjectLinks {
  readonly repo?: string;
  readonly live?: string;
}

export interface Project {
  readonly id: string;
  readonly category: ProjectCategoryId;
  readonly title: string;
  readonly summary: string;
  readonly highlights: readonly string[];
  readonly stack: readonly string[];
  readonly links: ProjectLinks;
}

export interface PopulatedProjectCategory {
  readonly category: ProjectCategory;
  readonly projects: readonly Project[];
}

export const PROJECT_CATEGORIES: readonly ProjectCategory[] = [
  { id: 'api', label: 'API' },
  { id: 'integration', label: 'Integration' },
  { id: 'automation', label: 'Automation' },
  { id: 'web', label: 'Web' },
] as const;

// Single source of truth for all projects; desktop category boxes & mobile flat deck both derive from this array.
export const PROJECTS: readonly Project[] = [
  {
    id: 'pharmasaas',
    category: 'api',
    title: 'PharmaSaaS',
    summary: 'Multi-tenant pharmacy management API',
    highlights: ['65+ endpoints', 'Database-per-tenant', 'LLM prescription parsing'],
    stack: ['ASP.NET Core', 'Clean Architecture', 'CQRS', 'OpenRouter'],
    links: {
      repo: 'https://github.com/MKFarag',
    },
  },
  {
    id: 'rahiq',
    category: 'api',
    title: 'Rahiq',
    summary: 'E-commerce backend API',
    highlights: ['73 use cases', 'Order state machine', '9 background jobs'],
    stack: ['ASP.NET Core', 'HybridCache', 'Hangfire', 'JWT'],
    links: {
      repo: 'https://github.com/MKFarag/Rahiq',
    },
  },
  {
    id: 'biometric-attendance',
    category: 'api',
    title: 'Biometric Attendance',
    summary: 'Fingerprint attendance API with hardware integration',
    highlights: ['Custom CQRS pipeline', 'Serial-port hardware', '132 unit tests'],
    stack: ['ASP.NET Core', 'Redis', 'Docker', 'JWT'],
    links: {
      repo: 'https://github.com/MKFarag/BiometricAttendance',
    },
  },
  {
    id: 'enterprise-integration',
    category: 'integration',
    title: 'Enterprise Integration',
    summary: 'Message flows routing and transforming data between systems',
    highlights: ['XML / JSON / CSV transforms', 'End-to-end MQ flows', 'SQL Server via ODBC'],
    stack: ['IBM ACE', 'IBM MQ', 'ESQL', 'DFDL'],
    links: {},
  },
  {
    id: 'enterprise-archiving',
    category: 'automation',
    title: 'Enterprise Archiving',
    summary: 'Metadata-driven document archiving built from a BRD',
    highlights: ['Custom document class', '7 metadata properties', 'Hierarchical filing rules'],
    stack: ['IBM FileNet', 'Content Navigator'],
    links: {},
  },
  {
    id: 'soa-java-handbook',
    category: 'web',
    title: 'SOA & Java Handbook',
    summary: 'Interactive handbook for Java and SOA, live on the web.',
    highlights: ['Live site', 'Interactive handbook'],
    stack: [],
    links: {
      live: 'https://soa-java-handbook.vercel.app/',
      repo: 'https://github.com/MKFarag/SOA-Java-Handbook',
    },
  },
] as const;

/**
 * Returns only categories that contain at least one project, preserving category order.
 */
export function getPopulatedCategories(): readonly PopulatedProjectCategory[] {
  const populated: PopulatedProjectCategory[] = [];
  for (const category of PROJECT_CATEGORIES) {
    const items = PROJECTS.filter((project) => project.category === category.id);
    if (items.length > 0) {
      populated.push({ category, projects: items });
    }
  }
  return populated;
}
