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
  readonly description: string;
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

// Single source of truth for all projects; desktop 3D archive, mobile box & static grid all derive from this array.
export const PROJECTS: readonly Project[] = [
  {
    id: 'pharmasaas',
    category: 'api',
    title: 'PharmaSaaS',
    description:
      'A multi-tenant pharmacy management API covering point of sale, inventory, procurement, customer loyalty and financial reporting, with prescription parsing powered by an LLM.',
    stack: ['ASP.NET Core', 'Clean Architecture', 'CQRS', 'OpenRouter'],
    links: {
      repo: 'https://github.com/MKFarag',
    },
  },
  {
    id: 'rahiq',
    category: 'api',
    title: 'Rahiq',
    description:
      'The backend of an e-commerce platform: cart, orders, payment verification, shipping and email workflows, built around a clear order lifecycle and background processing.',
    stack: ['ASP.NET Core', 'HybridCache', 'Hangfire', 'JWT'],
    links: {
      repo: 'https://github.com/MKFarag/Rahiq',
    },
  },
  {
    id: 'biometric-attendance',
    category: 'api',
    title: 'Biometric Attendance',
    description:
      'An attendance API that talks to a fingerprint device over a serial port, so check-ins from real hardware flow into a secure, permission-based system.',
    stack: ['ASP.NET Core', 'Redis', 'Docker', 'JWT'],
    links: {
      repo: 'https://github.com/MKFarag/BiometricAttendance',
    },
  },
  {
    id: 'enterprise-integration',
    category: 'integration',
    title: 'Enterprise Integration',
    description:
      'Message flows that receive, route and transform data between enterprise systems, converting between XML, JSON and CSV and tested end to end across the queues.',
    stack: ['IBM ACE', 'IBM MQ', 'ESQL', 'DFDL'],
    links: {},
  },
  {
    id: 'enterprise-archiving',
    category: 'automation',
    title: 'Enterprise Archiving',
    description:
      'A document archiving solution designed from a business requirements document: a custom document class, metadata-driven filing rules and a folder structure that mirrors how the departments work.',
    stack: ['IBM FileNet', 'Content Navigator'],
    links: {},
  },
  {
    id: 'soa-java-handbook',
    category: 'web',
    title: 'SOA & Java Handbook',
    description:
      'An interactive handbook for Java and service-oriented architecture, written to be read, searched and practiced from the browser.',
    stack: ['Java', 'SOA'],
    links: {
      live: 'https://soa-java-handbook.vercel.app/',
      repo: 'https://github.com/MKFarag/SOA-Java-Handbook',
    },
  },
  {
    id: 'this-portfolio',
    category: 'web',
    title: 'This portfolio',
    description:
      'The site you are on: a pixel-built, scroll-driven portfolio with a real-time 3D project archive.',
    stack: ['TypeScript', 'GSAP', 'Three.js'],
    links: {},
  },
] as const;

export function getCategoryLabel(categoryId: ProjectCategoryId): string {
  return PROJECT_CATEGORIES.find((cat) => cat.id === categoryId)?.label ?? categoryId;
}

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
