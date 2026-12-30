Build me a modern, production-ready website with best-practice SEO for search engines, AI answer engines, and social and messaging link previews. Deliver it as a single self-contained index.html file, with the HTML, CSS and JavaScript in that one file. Use no frameworks, no build step and no CDN dependencies, so it can be hosted free on GitHub Pages or Netlify. Images sit in an /images folder beside index.html. Also deliver robots.txt, sitemap.xml, site.webmanifest and a 404.html page as separate files.

BUSINESS DETAILS
Use these exactly. Where a value is still a bracketed placeholder, keep the placeholder. Do not invent content.
- Business name: [BUSINESS NAME]
- Legal entity: [LEGAL ENTITY NAME]
- Tagline: [TAGLINE]
- Domain: [DOMAIN, e.g. https://www.example.co.uk]
- Address: [ADDRESS]
- Phone: [PHONE]
- Email: [EMAIL]
- Services: [LIST SERVICES]
- Areas covered: [AREAS]
- Opening hours: [OPENING HOURS]
- Google Business Profile URL: [GBP URL]
- Other profile URLs (LinkedIn, Facebook, X, Instagram): [PROFILE URLS]
- Redress scheme: [REDRESS SCHEME NAME AND MEMBERSHIP NUMBER]
- Client money protection scheme: [CMP SCHEME NAME AND MEMBERSHIP NUMBER]

DESIGN
- Clean, minimal and professional.
- Define one accent colour as a CSS variable (--accent). Use neutral greys for everything else.
- No gradients, glassmorphism, decorative blobs, heavy shadows, emoji or cards wrapped around everything.
- Use a system font stack only.
- Use generous whitespace, a clear heading hierarchy and a line length of about 70 characters.
- Use tables where content is compared. Use inline SVG for any icons, or no icons.

PHOTOGRAPHY
- Do not use stock photos or invent image URLs. Reference photos as images/[FILE NAME].jpg using the placeholder names below.
- Hero: full-width photo images/hero.jpg with a flat dark overlay (no gradient) so white text stays readable.
- Services and areas: one photo placeholder per service, with text beside it. Alternate left and right on desktop, stack on mobile.
- Gallery: placeholders images/property-01.jpg to images/property-06.jpg. Clicking opens an accessible lightbox that closes with Escape, moves with arrow keys, traps focus and returns focus on close.
- Every image needs descriptive alt text, explicit width and height, loading="lazy" below the fold, and a srcset for 480w, 960w and 1600w.
- Add a comment at the top of the file listing each image to supply, with recommended size and format (WebP or JPEG, under 200 KB each).
- Name images descriptively for SEO, for example images/2-bed-flat-se16-living-room.jpg, not IMG_0042.jpg.

ANIMATION
- Hero: fade and upward slide on load, about 600ms.
- Section reveals: fade and slight upward slide on entering the viewport, using IntersectionObserver. Each element animates once.
- Photos: subtle scale of 1.03 on hover, transition only.
- Animate only transform and opacity. Keep transitions between 200ms and 600ms.
- Respect prefers-reduced-motion: disable all motion and show content immediately.
- Add a comment explaining how to switch animations off entirely.

SEO: ON-PAGE
- One H1 per page, containing the main service and area in natural language. Logical H2 and H3 order.
- Title tag under 60 characters, in the form "[Service] in [Area] | [BUSINESS NAME]".
- Meta description 140 to 155 characters, written as a clear summary with a call to action.
- Canonical link on every page using the domain placeholder.
- Descriptive, lowercase, hyphenated URLs. No query strings in internal links.
- Internal links between sections and to the contact page using descriptive anchor text, not "click here".
- Breadcrumb navigation with BreadcrumbList schema.
- Answer the common questions buyers and landlords ask in a visible FAQ section written in plain language. Do not invent answers that need legal or fee facts I have not given. Use [FEE DETAIL] placeholders instead.
- Include a visible "Last updated" date using a placeholder.
- Use hreflang="en-GB" and set the html lang attribute to en-GB.

SEO: STRUCTURED DATA
- Include JSON-LD for RealEstateAgent (a subtype of LocalBusiness) with name, address, telephone, email, url, logo, openingHours, areaServed, sameAs (profile URLs), and geo placeholders.
- Include WebSite schema with a SearchAction placeholder.
- Include Organization schema linking the legal entity.
- Include BreadcrumbList on inner pages.
- Do not add FAQPage schema as a rich-result play. Google limits FAQ rich results, so keep the FAQ visible for users and for AI answer engines.
- Validate all JSON-LD and state that it must pass the Schema Markup Validator and Rich Results Test.

SEO: SOCIAL AND MESSAGING PREVIEWS
- Open Graph tags: og:title, og:description, og:type, og:url, og:site_name, og:locale (en_GB), og:image (1200x630 placeholder) with og:image:alt.
- Twitter (X) card tags: summary_large_image with title, description and image.
- Add LinkedIn-specific and WhatsApp-compatible previews using the same Open Graph tags.
- Add favicon.ico, apple-touch-icon.png (180x180), icon-192.png and icon-512.png placeholders, and a site.webmanifest with name, short_name, theme_color and icons.
- Set theme-color meta tag using the accent colour.

SEO: TECHNICAL
- robots.txt: allow all crawlers, disallow nothing public, and link to sitemap.xml.
- sitemap.xml: list every page with lastmod placeholders and priority values.
- 404.html: helpful page with links back to the main sections and the contact page, and a noindex meta tag.
- Core Web Vitals targets: Largest Contentful Paint under 2.5s, Interaction to Next Paint under 200ms, Cumulative Layout Shift under 0.1. Achieve this with sized images, lazy loading, no render-blocking scripts (use defer), and inlined critical CSS.
- Use a single inline stylesheet and a single deferred script.
- Mobile-friendly layout at 360px, 768px and 1200px.
- HTTPS-only links. Use rel="noopener" on all external links.
- Add a Google Search Console and Bing Webmaster Tools verification meta placeholder in the head.
- Add a commented placeholder for analytics, but do not include an active tracker. No cookies unless I add them.

SEO: LOCAL AND ENTITY CONSISTENCY
- Use the business name, address and phone number exactly the same in the header, footer, contact section and schema, so search engines can match them to the Google Business Profile.
- Link to the Google Business Profile and the profile URLs from the footer using sameAs-matching links.
- Write area content in full sentences with local context. Do not create near-identical pages for each postcode.

ACCESSIBILITY (also supports SEO)
- Semantic HTML5: header, nav, main, section with aria-labelledby, footer.
- Skip link, visible focus styles and WCAG 2.2 AA colour contrast.
- Body text at least 16px. Tap targets at least 44px.
- Include lang, viewport meta and no autoplay media.

SECTIONS, IN ORDER
1. Header: text logo, navigation and a "Contact" button. On mobile, collapse to a menu with a keyboard-accessible toggle that sets aria-expanded.
2. Hero: full-width photo, H1, one supporting line, a primary button ("Book a valuation" or "Contact us") and a secondary text link.
3. Services: photo-and-text rows, not decorative cards.
4. How it works: numbered steps.
5. Gallery: the lightbox grid described above.
6. About: a short paragraph with placeholders.
7. FAQ: visible questions and answers, using the rules above.
8. Contact: a form with name, email, phone, message and consent checkbox, with clear inline validation. Submit to [FORM ENDPOINT], left as a placeholder. Show phone and email as plain links.
9. Footer: address, legal entity, memberships, opening hours, links to Privacy Policy and Cookie Policy (placeholders), profile links, and a copyright line that uses JavaScript to show the current year.

WRITING
- UK English, short sentences, sentence-case headings.
- No em dashes and no exclamation marks.
- Do not add sample testimonials, reviews, statistics or awards. Use [TESTIMONIAL] if a testimonials section is needed.

OUTPUT
1. index.html in one code block.
2. robots.txt, sitemap.xml, site.webmanifest and 404.html, each in its own code block.
3. A list of every image file to supply, with sizes.
4. A list of every text placeholder to fill in.
5. An SEO setup checklist: verify the site in Google Search Console and Bing Webmaster Tools, submit sitemap.xml, claim and match the Google Business Profile, run the Rich Results Test and Schema Markup Validator, check the social previews with the Facebook Sharing Debugger, LinkedIn Post Inspector and X Card Validator, and run Lighthouse for SEO, accessibility and performance.
