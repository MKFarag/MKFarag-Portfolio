export interface NavLink {
  readonly label: string;
  readonly href: string;
}

export interface SkillItem {
  readonly label: string;
  readonly highlight: boolean;
}

export interface OutroAction {
  readonly label: string;
  readonly href?: string;
  readonly action?: 'open-contact';
  readonly variant: 'primary' | 'outlined';
  readonly external?: boolean;
  readonly download?: string;
}

// Single source of truth for all site copy, links, projects and skills.
export const CONTENT = {
  identity: {
    name: 'Mohamed Khaled Farag',
    brand: 'MKFarag',
    title: 'Software Engineer',
    location: 'Cairo, Egypt',
    email: 'mohammedkhaled.fa@gmail.com',
    linkedin: 'https://linkedin.com/in/mk-farag/',
    github: 'https://github.com/MKFarag',
    portraitSrc: '/portrait.png',
    cvSrc: '/cv.pdf',
    cvDownloadName: 'Mohamed_Khaled_CV.pdf',
  },
  meta: {
    title: 'Mohamed Khaled — Software Engineer | MKFarag',
    description:
      'Software Engineer building web apps, RESTful APIs, and integration & automation systems. Based in Egypt.',
    canonicalUrl: 'https://mkfarag.vercel.app/',
    ogImageUrl: 'https://mkfarag.vercel.app/og-image.png',
    ogImageAlt: 'Mohamed Khaled Farag — Software Engineer pixel portrait',
    skipToContent: 'Skip to content',
  },
  nav: {
    ariaLabel: 'Primary navigation',
    links: [
      { label: 'Projects', href: '#projects' },
      { label: 'Skills', href: '#skills' },
      { label: 'Contact', href: '#outro' },
    ] satisfies readonly NavLink[],
  },
  hero: {
    lines: [
      "Hi, I'm Mohamed.",
      'Software Engineer.',
      'Web apps. APIs. Integrations. Automation.',
      'Scroll — see what I can build for you.',
    ] as const,
    scrollHint: 'Scroll to explore',
    portraitRegionLabel: 'Pixel portrait stage',
  },
  projectsSection: {
    heading: 'Selected Work',
    // Mobile (< 768px) single-box hint & category chip labels
    hint: 'Select a project',
    allCategoryLabel: 'All',
    categoryFilterAriaLabel: 'Filter projects by category',
    // Desktop (>= 768px) 3D horizontal carousel, archive & tray hints and controls
    shelfHint: 'Swipe or use the arrows. Click a box to open it',
    shelfHintTraySuffix: 'Opened cards stay on the tray',
    selectedHint: 'Pick a project',
    cardOpenHint: 'Click anywhere else to put it on the tray',
    backButtonLabel: '← back',
    backButtonAriaLabel: 'Go back one level',
    resetButtonLabel: 'Reset',
    resetButtonAriaLabel: 'Reset projects and return tray cards to boxes',
    prevBoxAriaLabel: 'Previous category box',
    nextBoxAriaLabel: 'Next category box',
    goToCategoryAriaPrefix: 'Focus',
    reopenTrayAriaPrefix: 'Reopen',
    moreOnGithubLabel: 'More on GitHub →',
    moreOnGithubHref: 'https://github.com/MKFarag',
    // Accessibility labels & aria-live announcements
    openCategoryAriaPrefix: 'Open',
    openCategoryAriaSuffix: 'projects',
    openProjectAriaPrefix: 'Open',
    openedAnnouncementSuffix: 'opened',
    movedToTrayAnnouncementSuffix: 'moved to the tray',
    backToBoxesAnnouncement: 'Back to boxes',
    resetAnnouncement: 'Reset',
    catalogAriaLabel: 'All projects by category',
    sceneControlsAriaLabel: '3D project archive controls',
    boxLabel: 'Projects',
    desktopGithubLabel: 'GitHub →',
    desktopLiveLabel: 'Live ↗',
    buttonsAriaLabel: 'Projects',
    closeCardAriaLabel: 'Close project details',
    prevCardAriaLabel: 'Previous project',
    nextCardAriaLabel: 'Next project',
  },
  skillsSection: {
    heading: 'Stack & Capabilities',
    skills: [
      // Highlighted core skills (7)
      { label: 'ASP.NET Core', highlight: true },
      { label: 'Spring Boot', highlight: true },
      { label: 'ECM', highlight: true },
      { label: 'IBM ACE', highlight: true },
      { label: 'IBM MQ', highlight: true },
      { label: 'RESTful API', highlight: true },
      { label: 'Laravel', highlight: true },
      // Regular skills (30)
      { label: '.NET', highlight: false },
      { label: 'C#', highlight: false },
      { label: 'Java', highlight: false },
      { label: 'PHP', highlight: false },
      { label: 'C++', highlight: false },
      { label: 'HTML', highlight: false },
      { label: 'CSS', highlight: false },
      { label: 'JavaScript', highlight: false },
      { label: 'EF Core', highlight: false },
      { label: 'ESQL', highlight: false },
      { label: 'Jakarta EE', highlight: false },
      { label: 'IBM API Connect', highlight: false },
      { label: 'IBM webMethods', highlight: false },
      { label: 'IBM BAW', highlight: false },
      { label: 'IBM ODM', highlight: false },
      { label: 'SQL Server', highlight: false },
      { label: 'PostgreSQL', highlight: false },
      { label: 'MongoDB', highlight: false },
      { label: 'Redis', highlight: false },
      { label: 'Docker', highlight: false },
      { label: 'CI/CD', highlight: false },
      { label: 'Microservices', highlight: false },
      { label: 'System Design', highlight: false },
      { label: 'Clean Architecture', highlight: false },
      { label: 'CQRS', highlight: false },
      { label: 'DDD', highlight: false },
      { label: 'SOLID', highlight: false },
      { label: 'Design Patterns', highlight: false },
      { label: 'Unit Testing', highlight: false },
      { label: 'LLM Integration', highlight: false },
    ] satisfies readonly SkillItem[],
    education: {
      prefix: 'Trained at',
      items: [
        'NTI — SOA & Microservices (IBM)',
        'ITI — .NET Development',
        'Zagazig University — B.Sc. Computer Science',
      ] as const,
    },
  },
  testimonialsSection: {
    heading: 'What people say',
    trackAriaLabel: 'Testimonials',
  },
  outro: {
    lines: [
      "Need a web app? I'll build it.",
      "Need a RESTful API or an API-driven system? That's my core.",
      "Need systems integrated or automated? That's me too.",
      "Let's build something.",
    ] as const,
    accentLineIndex: 3,
    sub: 'Open to software engineering roles.',
    portraitRegionLabel: 'Reassembled pixel portrait stage',
    actions: [
      {
        label: 'Send me a message',
        action: 'open-contact',
        variant: 'primary',
      },
      {
        label: 'Email',
        href: 'mailto:mohammedkhaled.fa@gmail.com',
        variant: 'outlined',
      },
      {
        label: 'LinkedIn',
        href: 'https://linkedin.com/in/mk-farag/',
        variant: 'outlined',
        external: true,
      },
      {
        label: 'GitHub',
        href: 'https://github.com/MKFarag',
        variant: 'outlined',
        external: true,
      },
      {
        label: 'Download CV',
        href: '/cv.pdf',
        variant: 'outlined',
        download: 'Mohamed_Khaled_CV.pdf',
      },
    ] satisfies readonly OutroAction[],
  },
  contactForm: {
    title: 'Send me a message',
    subtitle: 'Web apps, APIs, integrations, or automation — tell me what you need.',
    closeAriaLabel: 'Close contact form',
    closeButtonLabel: 'Close',
    fields: {
      name: {
        label: 'Name',
        placeholder: 'Your name',
        requiredError: 'Please enter your name.',
      },
      email: {
        label: 'Email',
        placeholder: 'you@example.com',
        requiredError: 'Please enter your email.',
        invalidError: 'Please enter a valid email address.',
      },
      need: {
        label: 'What do you need?',
        requiredError: 'Please choose what you need.',
        options: [
          'Web app',
          'API / API-driven system',
          'Integration & automation',
          'Other',
        ] as const,
      },
      message: {
        label: 'Message',
        placeholder: 'Briefly describe your project, scope, or timeline...',
        requiredError: 'Please write at least 10 characters.',
      },
    },
    honeypotFieldName: 'website',
    fromName: 'Portfolio — MKFarag',
    submitLabel: 'Send message',
    sendingLabel: 'Sending...',
    successHeading: 'Message delivered.',
    successBodyBeforeName: 'Thanks, ',
    successBodyBetween: ". I'll reply to ",
    successBodyAfterEmail: ' as soon as I can.',
    successFallbackName: 'friend',
    successStatusLabel: 'status: delivered',
    successCvLinkLabel: 'Download CV',
    errorHeading: "Couldn't send that.",
    errorBodyPrefix: 'Please try again, or email me directly at',
    cooldownPrefix: 'Message recently sent. Please wait',
    cooldownSuffix: 's before sending another.',
  },
  ruler: {
    scrollbarAriaLabel: 'Page position',
    navAriaLabel: 'Sections',
    sections: [
      { id: 'hero', label: 'HELLO', navLabel: 'Hello' },
      { id: 'projects', label: 'WORK', navLabel: 'Work' },
      { id: 'skills', label: 'STACK', navLabel: 'Stack' },
      { id: 'testimonials', label: 'PEOPLE', navLabel: 'People' },
      { id: 'outro', label: 'CONTACT', navLabel: 'Contact' },
    ] as const,
  },
} as const;
