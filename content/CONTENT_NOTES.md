# Content notes for site-content.json

Source: `content/site-copy-raw.md` (owner's verbatim copy, 2026-12-15). Line numbers below refer to that file.

`site-content.json` keeps the owner's wording exactly. The only mechanical changes:
- removed `?utm_source=chatgpt.com` / `&utm_source=chatgpt.com` from every URL (21 occurrences)
- joined citations that were broken across lines and trimmed stray leading spaces
- turned markdown links into `{text, url}`
- moved the inline source-link labels at the end of summaries/descriptions (e.g. `[ejrsme.icrsme.com](…)`, `[Simon & Schuster](…)`, `[App Store](…) (https://www.hellohistory.ai/)`) into each item's `links[]`, so the prose reads cleanly
- removed the quotation marks around podcast/news titles and the `·` year separators on awards; these are now separate fields

---

## (a) Excluded text (editorial notes to the owner, not site copy)

| # | Line | Original text | What was done |
|---|------|---------------|---------------|
| 1 | 4 | `About Me (Short Version…this might be better)` | Heading kept as "About Me". The parenthetical (an editing aside) was dropped. The short version is used as the hero, as the note suggests. |
| 2 | 8 | `About Dr. Sumreen Asim (Long Version)` | Heading kept as "About Dr. Sumreen Asim". "(Long Version)" was dropped. |
| 3 | 36 | `Publications (Make the layout like the following: https://www.brookewhitworth.com/bridging-the-gap …not sure)` | Heading kept as "Publications". The layout note and reference URL were dropped; they are design input for the build. |
| 4 | 67 | `2. Complete publication list — Group the rest by type, such as peer-reviewed articles, books and chapters, and practitioner-focused publications.` | Kept only the heading "Complete publication list". `groups` is empty because no further publications were supplied. |
| 5 | 68 | `3. More scholarship — Link to your CV, Google Scholar (https://scholar.google.com/citations?user=AXK8_OcAAAAJ&hl=en), or ORCID (https://orcid.org/0000-0003-1652-3976) for presentations and the full record.` | The instruction was dropped. The heading "More scholarship" and the Google Scholar/ORCID URLs were kept as links. The CV link is `null`. |
| 6 | 74–82 | `* Featured topics, each with a title and a brief description:` / five topic titles / `* Selected recent presentations to show experience and range.` / `* An invitation to connect about tailoring a session to a school, conference, or organization.` / `* A link to your CV for the complete presentation history.` | The bullet list is a to-do list, so it was excluded. The five topic titles (Picture Books as an Entry Point to Integrated STEM; Inquiry-Based STEM and Productive Struggle; AI in Elementary STEM: Practical and Ethical Approaches; Designing Responsive Online Professional Learning for STEM Educators; Global STEM Role Models and Representation) were kept as `featured_topics` with `description: null`, so the owner can approve or replace them. |
| 7 | 147 | `I’d lead with STEM and teaching resources—tools you use, picture books you recommend, and hands-on materials—then give Travel Favorites its own clearly labeled section or page. That lets your personal interests add warmth without making educators and potential clients sort through unrelated recommendations. For each item, include a short note about why you use it, who it may suit, and any access or cost considerations.` | Excluded (advice to the owner). Its structure was followed: STEM groups first, Travel last as its own subgroup. |
| 8 | 148 | `Amazon links are possible, but if they’re affiliate links, Amazon requires its Associate disclosure on your site, and the FTC says the commission relationship should be disclosed clearly near the recommendation or link. [Associates Program Operating Agreement](https://affiliate-program.amazon.com/help/operating/agreement/?utm_source=chatgpt.com)` | Excluded. See issue B12. |
| 9 | 149 | `A simple structure could be:` | Excluded. |
| 10 | 151 | `* EdTech I Use — what it helps with and how you use it` | Subgroup title kept as "EdTech I Use". The descriptor after the dash was dropped. |
| 11 | 172 | `* Picture Books for STEM — books and the ideas they can open up` | Dropped. The owner's own heading on line 174, "Picture Books for Meaningful STEM Learning", is used instead. |
| 12 | 187, 197 | `* Hands-On Materials That Invite Inquiry`, `* Travel Favorites` | These read as real headings, so they were kept as subgroup titles. |

The Favorite Tools page has no intro paragraph of its own (lines 146–149 were all advice). The owner may want to add one.

---

## (b) Issues that need the owner's decision (NOT fixed in the JSON)

### Wording problems
1. **Bookending summary is written in the second person** (line 62, `publications.selected[4].summary`): "It reflects **your** interest in using picture books as an inviting entry point for meaningful, inquiry-based STEM learning." This reads like a note from an AI assistant. Suggested fix: "It reflects my interest…" or remove the sentence.
2. **Kalenda citation repeats words** (lines 46–48): "Developing global competency skills among **preservice educators childhood educators** using diverse children’s storybooks." The heading on line 44 says "Preservice Childhood Educators", so the citation probably should too.
3. **Testimonial grammar** (line 117): "meet with **my team I** on multiple occasions" (probably "my team and me" or "my team and I"). Also: "provided **really helped guidance** for our program" (probably "really helped guide our program" or "provided really helpful guidance"). Because this is a quotation, the change needs the author's (Justin Magaw's) approval.
4. **Justice-oriented article: the title differs between heading and citation** (lines 56 and 58–59). The heading says "Teaching Justice-**Oriented Technology Pedagogy**: An Inquiry-**Based** Approach for Teacher Educators to **Critically Address Edtech**". The citation says "Teaching Justice-**Technology Integration**: An Inquiry Based Approach for Teacher Educators to **Address Edtech Critically**". The CITE URL slug matches the heading. Also check: "24 (4)" has a space and the URL ends with "/.", and the authors are written "Milman, N. & Henderson" without the serial comma.
5. **"Growing Tomorrow’s STEM Teachers" vs "Growing Tomorrow’s STEM Educators"**: the program is "Teachers" on lines 33 and 214, but the 2020 news headline on line 142 says "Educators". If that is the article's real headline, keep it, but confirm the program's official name.
6. **"The full award record can be listed in my CV."** (line 24, Teaching Recognition) reads like a planning note. "…is listed in my CV" (with a link) is probably meant, and no CV link exists (see 10).
7. **The Generative AI items end with internal-sounding caveats** (lines 157, 161, 163): "The framework is a draft to check against current course requirements and pilot with students." / "It is a discussion draft that would need stakeholder input and organizational review before any program decision." / "It is intended to be tailored with local cost estimates and budget guidance." These read as AI disclaimers rather than public copy. Confirm the owner wants them public.
8. **The "Generative AI in My Work" section sits inside Favorite Tools** (lines 154–164). It describes professional practice, not a tool recommendation. It might fit better under Teaching or Leadership, or as its own panel. It is kept as the `ai` subgroup, as briefed.

### Missing content
9. **Presentations has no real content beyond the intro.** The topic descriptions, the selected recent presentations, and the "connect" invitation (lines 74–82) are all still to be written.
10. **No CV link anywhere.** It is referenced on lines 24, 68 and 82. `person.cv_url`, `publications.more_scholarship` (CV) and `presentations.cv_url` are `null`.
11. **The complete publication list is missing** (line 67). Only 5 selected publications were supplied.
12. **Amazon links may need an affiliate disclosure.** There are 5 picture books and the Energy Stick, all `amazon.com/dp/…` links. If any are Amazon Associates links, the site needs the Associates disclosure and an FTC-style notice near the links (`tools.affiliate_disclosure` is `null`, ready for text). The current URLs have no affiliate tag. If they are not affiliate links, no disclosure is needed.
13. **Links with no target:**
    - "[Contact me.]" on line 145 has no URL or email (`media.cta.link.url: null`). The site has no contact address anywhere.
    - News and Features items (lines 139–143) have no links.
    - Three of the four podcasts have no links.
    - The 2026 AI publication (line 42) has no link or DOI.
14. **The first publication's citation has no DOI or URL**, unlike the others.
15. **No org given for most awards.** `org` is `null` except for the ASTE awards. Each name already implies the body (IU, HASTI, AERA, Clute), so this is optional.

### Consistency and typos
16. **Award naming:** Teaching (line 23) says "Outstanding Science Teacher Educator of the Year and Innovation in Teaching Science Teachers". Awards (lines 87–90) say "2027 ASTE Award I: …" and "Award IV: …". Both are fine, just inconsistent.
17. **Time-sensitive wording:** "will be presented at the ASTE conference on January 9, 2027" (line 30) and "recognition scheduled for January 2027" (lines 89, 92). These become out of date after 9 Jan 2027, about 4 weeks after this copy was written. Plan a post-conference update ("received", "presented").
18. **Funding total:** "$1.44 million" is consistent in both places (lines 13 and 213); no "$1.4M" variant appears. Capitalisation differs: "PI, co-PI, and project director" (line 13) vs "PI, Co-PI, and Project Director" (lines 34, 213).
19. **Author initials:** "Wieselmann, J. R." (line 42) vs "Wieselmann, J." (line 52). The 2025 citation also has a stray comma, "Menon, D., (2025)", and no period after the year. Citation styles vary across all five entries (period vs none after the year, title case vs sentence case).
20. **Curiscope naming:** "the Curiscope T-shirt" (line 12) vs "Curiscope Virtuali-Tee" (line 167).
21. **Abbreviations:** "IUS Administrative Faculty Fellow" (line 216) vs "IU Southeast" elsewhere. "CSPD Week" (line 121) is never spelled out on the consulting page; it appears as "Indiana Computer Science Professional Development Week" on line 13. "FACET" (line 217) is used after its expansion, which is fine. "GOH" (line 13) is used only once.
22. **"Edtech" vs "EdTech":** line 56 vs line 151.
23. **Consulting services list formatting is broken in the source** (lines 121–124). It mixes `*` bullets and a `·` tab bullet. "Professional learning" and "External evaluation and assessment" run their title straight into the description with no punctuation. "Program and curriculum design…" has no description. These were split into `{title, description}` without changing the words.
24. **Media list order:** "Read It Right Radio Show collaboration — IU Southeast Media (2026)" (line 143) is last, although the list otherwise runs newest first. It is also the only item that is not a quoted title.
25. **"Science and Children, 61(1)" is dated 2024, but the DOI is from 2023** (`…2023.2292396`). This is probably online-first, so it's fine, but worth checking.
26. **Explore.org and "Story Time From Space’s Notable Notebooks"** (line 12) are mentioned, but nothing on the site links to them.

---

## (c) Proposed garden zones

The visitor walks one path through a botanical garden. There are 6 main scenes; each has a flower bed and a hero butterfly whose wing colour is roughly complementary to the flowers, so it stands out. The remaining sections become readable pages/panels opened from a scene, which keeps the scroll length reasonable.

| Zone | Section(s) | Garden scene | Hero butterfly wing colour | Secondary pages opened from this zone |
|------|-----------|--------------|----------------------------|-------------------------------------|
| 1 | **Home**: short about as hero, "Read more" opens the long about | Lavender (*Lavandula angustifolia*) rows, purple (already built) | Gold (already built) | Long about panel |
| 2 | **Teaching** | Sunflower (*Helianthus annuus*) field, yellow-gold with dark centres | Violet/indigo (blue-violet, e.g. #4B3C8C, like a purple emperor's sheen) | none |
| 3 | **Research & Grants** | Delphinium (*Delphinium elatum*) spires, deep cornflower blue | Orange (monarch-like, #E8761E with black veins) | **Publications** page (selected publications, then full list, Scholar/ORCID/CV) |
| 4 | **Presentations & Consulting** ("Work with me"): presentations intro + consulting intro + testimonial | Red rose garden (*Rosa* hybrid teas), crimson | Malachite green (jade, #2FA36B, like *Siproeta stelenes*) | **Presentations** page (topics, recent talks), **Consulting services** panel, **Podcasts & Media** page |
| 5 | **Awards & Recognition**: featured ASTE awards in the scene | Orange marigold/dahlia border (*Tagetes*, *Dahlia* 'Café au Lait' accents), warm orange | Electric cerulean blue (#1F7FD6, like a Ulysses swallowtail) | Full awards list panel |
| 6 | **Academic Leadership**: closing scene with contact invitation | Pink and white cosmos (*Cosmos bipinnatus*) meadow, soft magenta | Chartreuse/lime (#B8D43A, brimstone-like yellow-green) | **Favorite Tools** page (EdTech, Generative AI, Picture Books, Hands-On, Travel) |

Why this layout:
- Each zone has a distinct flower hue (purple, yellow, blue, red, orange, pink) and a distinct butterfly colour (gold, violet, orange, green, blue, lime), so no two adjacent zones look alike.
- Every bed is a common botanical-garden display plant that flowers in summer, so all six can believably bloom together.
- **Publications, Presentations, Media and Tools are long or reference-heavy.** They work better as normal pages than as text beside a butterfly.
- Presentations is grouped with Consulting because its own copy is still mostly placeholder (issue B9).
- Media is low-priority in the main walk, so it lives behind zone 4's "speaking & media" link.
- Tools (including Travel) sits off the final zone as a "garden shed / potting bench" style link, in keeping with the owner's advice to keep personal items separate.
- If a 7th scene is wanted later, give **Publications** its own zone between Research and Presentations: white Shasta daisies (*Leucanthemum × superbum*) or white foxgloves, with a deep red or black-and-red butterfly (e.g. a red admiral).
