export interface TestimonialItem {
  readonly quote: string;
  readonly name: string;
  readonly role: string;
  readonly link?: string;
}

// Consented testimonials ordered newest first (from Google Form CSV export).
export const TESTIMONIALS: readonly TestimonialItem[] = [
  {
    quote: 'He is a dedicated person. He is hard working person. He is creative',
    name: 'Mr. Mohamed Turky',
    role: 'English Instructor',
    link: 'https://www.linkedin.com/in/mohamed-turky-9730bb1bb/',
  },
  {
    quote:
      "I met Farag during the NTI program and had the chance to work closely with him. He's a very supportive and cooperative teammate who is always willing to help others and share what he knows. Working with him was a great experience, and I'd gladly collaborate with him again.",
    name: 'Eslam Magdy',
    role: 'Classmate at NTI',
    link: 'https://www.linkedin.com/in/eng-islam-magdy/',
  },
  {
    quote:
      'He is a very passionate, hardworking, and well-organized individual who demonstrates a strong willingness to learn and continuously improve. He is a quick learner with excellent teamwork and collaboration skills. What particularly stands out is his supportive attitude and willingness to help his colleagues. His dedication, positive mindset, and commitment to personal and professional growth make him a valuable addition to any team. It was a pleasure having him as one of my students, and I believe he has a promising career ahead of him.',
    name: 'Mariam Jamal',
    role: 'Mentor',
    link: 'https://www.linkedin.com/in/mariam-jamal-abdelgawad',
  },
  {
    quote:
      'Working with Farag was a great experience. He is supportive, helpful, and always willing to share his knowledge. I really enjoyed working with him and learned a lot throughout the experience.',
    name: 'Jailan hammad',
    role: 'Classmate',
    link: 'https://www.linkedin.com/in/jailan-hammad-305523336/',
  },
  {
    quote:
      "Farag is extremely hard working and dedicated. I admire how much effort he puts into helping others and understanding new concepts. He's a great person to work on projects with.",
    name: 'Baher Adawy',
    role: 'Friend',
    link: 'https://www.linkedin.com/in/baher-adawy-ba113127a/',
  },
  {
    quote:
      'Farag is very cooperative and highly skilled at what he does. He is always helpful and professional, and it’s great working with him.',
    name: 'Khloud',
    role: 'Classmate',
    link: 'https://www.linkedin.com/in/khloud-mahmoud-828741324/',
  },
];
