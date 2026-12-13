export interface TestimonialItem {
  readonly quote: string;
  readonly name: string;
  readonly role: string;
  readonly link?: string;
}

// TODO: REMOVE PLACEHOLDERS BEFORE DEPLOY — replace with real consented testimonials
// (or leave this array empty to hide the entire Testimonials section automatically).
export const TESTIMONIALS: readonly TestimonialItem[] = [
  {
    quote:
      'Placeholder testimonial for layout verification — Mohamed consistently delivers clean web apps, APIs, and enterprise integrations without friction.',
    name: 'Placeholder Colleague',
    role: 'Software Engineer (TODO: remove)',
    link: 'https://www.linkedin.com/in/mk-farag/',
  },
  {
    quote:
      'هذا نص تجريبي مؤقت للتحقق من عرض التوصيات باللغة العربية واتجاه النص من اليمين إلى اليسار بشكل سليم.',
    name: 'اسم تجريبي',
    role: 'زميل عمل (TODO: remove)',
  },
];
