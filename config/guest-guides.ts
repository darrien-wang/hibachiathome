import {
  EXTRA_PROTEIN_PRICE, FREE_CHANGE_HOURS, FULL_SETUP_PER_GUEST, GUEST_TIERS, GUESTS_PER_TABLE,
  MINIMUM_SPEND, TABLES_CHAIRS_PER_GUEST, TRAVEL_FREE_RADIUS_MILES, TRAVEL_RATE_PER_MILE,
  UTENSILS_PER_GUEST, WHITE_CLOTH_PER_TABLE, calcSimpleEstimate, calcTravelFee,
} from "@/config/pricing-rules"
import { premiumProteins } from "@/config/menu-items"

export const guideTopics = ["The menu & table", "Price & travel", "Booking your date", "Party day"] as const

export type GuestGuide = {
  category: typeof guideTopics[number]
  slug: string
  title: string
  excerpt: string
  date: string
  sections: { heading: string; text: string }[]
  next: { label: string; href: string }
  related: string
  coverImage: string
}

const date = "2026-12-20"
const money = (n: number) => "$" + n.toFixed(2)
const standard = (adults: number, kids = 0, rentals = 0) =>
  calcSimpleEstimate({ adults, kids, rentals, weekdaySpecial: false })
const lobster = premiumProteins.find((p) => p.id === "lobster")!.price
const meal = "/gallery/real-hibachi-party-southern-california-dinner-06.jpg"
const grill = "/gallery/real-hibachi-party-los-angeles-chef-grill-setup-03.jpg"
const backyard = "/gallery/blog/real-hibachi-party-los-angeles-backyard-event-02.jpg"
const family = "/gallery/blog/real-hibachi-party-orange-county-family-event-04.jpg"
const seating = "/gallery/real-hibachi-tables-chairs-black-linen-backyard.jpg"
const seats = Math.ceil(12 / GUESTS_PER_TABLE)
const eightSeats = 8 * TABLES_CHAIRS_PER_GUEST
const dinnerWithSeating = standard(8, 0, eightSeats)

export const guestGuides: GuestGuide[] = [
  {
    category: "The menu & table", date, coverImage: seating,
    slug: "hibachi-tables-chairs-place-settings",
    title: "Does hibachi at home include tables, chairs and plates?",
    excerpt: `You can use your own setup or rent ours with your party. Tables, chairs and black tablecloths cost $${TABLES_CHAIRS_PER_GUEST} per guest. Add place settings for $${UTENSILS_PER_GUEST} per guest.`,
    sections: [
      {
        heading: "How many tables for 12 people?",
        text: `For 12 seats, we bring ${seats} six-foot folding tables and 12 chairs. That comes to $${12 * TABLES_CHAIRS_PER_GUEST} with black tablecloths or $${12 * FULL_SETUP_PER_GUEST} with place settings too. White tablecloths add $${WHITE_CLOTH_PER_TABLE} per table. The chef arranges the tables to fit your space.`,
      },
      {
        heading: "Which plates and utensils are included?",
        text: "A place setting includes two plates, a knife, fork, spoon and napkin. You can ask for chopsticks at no extra charge. Please supply your own cups.",
      },
      {
        heading: "Already have a patio set?",
        text: "Count the seats you have and tell us what you still need before the event. Confirm the rental quantities separately so we can pack what you need.",
      },
    ],
    next: { label: "See the table setups", href: "/rentals" },
    related: "hibachi-party-guest-count-changes",
  },
  {
    category: "The menu & table", date, coverImage: meal,
    slug: "hibachi-protein-choices-upgrades",
    title: "How do I choose two hibachi proteins? What costs extra?",
    excerpt: "Each adult chooses two portions from chicken, steak, shrimp, salmon and tofu. Guests can pick different combinations or double up on a favorite.",
    sections: [
      {
        heading: "How much does it cost to swap in lobster or add it as a third protein?",
        text: `If you choose steak and lobster tail, the lobster replaces one of your two choices and adds $${lobster}. If you keep steak and shrimp and add lobster tail, the third portion costs $${EXTRA_PROTEIN_PRICE} plus the $${lobster} upgrade. That adds $${EXTRA_PROTEIN_PRICE + lobster} for that guest.`,
      },
      {
        heading: "How to collect everyone’s order",
        text: "Ask for two picks for each adult and each child ages 5–12. Kids get half portions. Have anyone who wants an extra portion put it on a separate line. That way, “steak, shrimp, lobster” won’t leave you guessing which two they meant.",
      },
    ],
    next: { label: "Browse the menu", href: "/menu" },
    related: "hibachi-dinner-portions-and-sides",
  },
  {
    category: "The menu & table", date, coverImage: meal,
    slug: "hibachi-dinner-portions-and-sides",
    title: "How much food comes with a hibachi dinner at home?",
    excerpt: "An adult dinner includes two protein portions, garlic butter fried rice, grilled vegetables and a side salad. Kids ages 5–12 get half portions.",
    sections: [
      {
        heading: "What does steak and shrimp look like?",
        text: "For an adult, that combination includes 4.5 ounces of steak and five jumbo shrimp. The sides include 8 ounces of fried rice, 4 ounces of grilled vegetables and a salad with ginger dressing.",
      },
      {
        heading: "Can we get extra rice?",
        text: "Yes. Tell us before your party if you’d like extra fried rice or vegetables so the chef can bring enough. Those extra sides are free. Adding chicken or shrimp to the rice is a separate menu upgrade.",
      },
    ],
    next: { label: "See the sides and upgrades", href: "/menu" },
    related: "hibachi-protein-choices-upgrades",
  },
  {
    category: "The menu & table", date, coverImage: meal,
    slug: "vegetarian-vegan-hibachi-party",
    title: "Can a vegetarian or vegan guest join our hibachi dinner?",
    excerpt: "Yes. Vegetarian guests can choose tofu and extra vegetables. We can also prepare a vegan meal with plant-based ingredients. The same per-person rate applies. Tell us when you book.",
    sections: [
      {
        heading: "How do I order for a mixed group?",
        text: "List the meals separately so the kitchen can count them. For a group of ten, you might write “Eight steak and shrimp dinners, one vegetarian dinner with tofu and one vegan dinner.” Ask us to confirm the rice, sides and sauces for each special meal.",
      },
      {
        heading: "What if someone also has a food allergy?",
        text: "Flag the allergy separately when you book. Tell us which guest’s meal it affects and which ingredient to check. Ask us to review the ingredients with you before settling on that meal. We can’t guarantee an allergen-free kitchen.",
      },
    ],
    next: { label: "Ask about your group’s menu", href: "/contact" },
    related: "hibachi-protein-choices-upgrades",
  },
  {
    category: "Price & travel", date, coverImage: backyard,
    slug: "hibachi-at-home-small-group-minimum",
    title: "Can I book hibachi at home for fewer than 10 people?",
    excerpt: `Yes. Real Hibachi has a $${MINIMUM_SPEND} event minimum. You can book for a smaller group and order for the people who are actually coming.`,
    sections: [
      {
        heading: "What would dinner for eight cost?",
        text: `At the standard adult rate of ${money(GUEST_TIERS.adult.price)}, eight meals come to ${money(standard(8).subtotal)}. The minimum brings that to ${money(standard(8).total)} before travel and gratuity. There’s no need to enter ten guests to request the quote.`,
      },
      {
        heading: "Can rentals count toward the minimum?",
        text: `Yes. For the same eight guests, tables and chairs with black tablecloths add $${eightSeats}. The meals and seats together come to ${money(dinnerWithSeating.subtotal + eightSeats)}. After the minimum, that’s ${money(dinnerWithSeating.total)} before travel and gratuity.`,
      },
    ],
    next: { label: "Check your group’s price", href: "/quote" },
    related: "hibachi-tables-chairs-place-settings",
  },
  {
    category: "Price & travel", date, coverImage: family,
    slug: "hibachi-at-home-kids-prices",
    title: "What ages count as kids for hibachi at home?",
    excerpt: `Children under 5 eat free. Ages 5–12 get half portions at ${money(GUEST_TIERS.child.price)} each. Guests 13 and up pay the adult rate of ${money(GUEST_TIERS.adult.price)}. These are standard rates.`,
    sections: [
      {
        heading: "How do I count a 12-year-old and a 13-year-old on the quote?",
        text: "Enter the 12-year-old in Kids 5–12 and the 13-year-old in Adults. Keep a separate count of children under 5 for the seating plan, even though they eat free. The free option doesn’t include a separate protein order.",
      },
      {
        heading: "A family dinner with ten adults and two kids",
        text: `If the children are 6 and 9, the standard meal total is ${money(standard(10, 2).total)} before upgrades, rentals, travel and gratuity. The event minimum is $${MINIMUM_SPEND}.`,
      },
      {
        heading: "What about weekday dinners?",
        text: `On eligible Mondays through Thursdays the rates are ${money(GUEST_TIERS.adult.weekdayPrice)} per adult and ${money(GUEST_TIERS.child.weekdayPrice)} per child. Holiday periods are excluded. Choose the date on your quote to see which rate applies.`,
      },
    ],
    next: { label: "Check rates for your date", href: "/quote" },
    related: "hibachi-at-home-small-group-minimum",
  },
  {
    category: "Price & travel", date, coverImage: backyard,
    slug: "hibachi-chef-travel-fee",
    title: "How much is the travel fee for a hibachi chef?",
    excerpt: `The first ${TRAVEL_FREE_RADIUS_MILES} driving miles from our West Covina location are free. After that, it’s $${TRAVEL_RATE_PER_MILE} per additional mile for the party. We confirm the fee using your event address.`,
    sections: [
      {
        heading: "A 75-mile drive",
        text: `If the measured drive is 75 miles, ${75 - TRAVEL_FREE_RADIUS_MILES} miles are billable. That works out to ${money(calcTravelFee(75))} for the trip. With 12 people, you still add that amount just once. Travel is separate from the $${MINIMUM_SPEND} event minimum.`,
      },
      {
        heading: "Still choosing between two rentals?",
        text: "Start with a city or ZIP code. Two homes in the same town can be different distances by road. Once you have the address, ask us to confirm the route and final fee. If the distance hasn’t loaded, check with us before assuming travel is free.",
      },
    ],
    next: { label: "Find your service area", href: "/hibachi-at-home" },
    related: "vacation-rental-hibachi-host-permission",
  },
  {
    category: "Booking your date", date, coverImage: family,
    slug: "hibachi-quote-vs-reservation",
    title: "Does a hibachi quote reserve my date?",
    excerpt: "No. A quote gives you a price. To hold the date, finish the “Lock your date” step or wait for our team to confirm your booking request.",
    sections: [
      {
        heading: "What do I need for a quote?",
        text: "On our quote page, enter your US mobile number and email and agree to receive texts. Choose the event date and start time, enter a city or ZIP code and estimate how many adults and kids ages 5–12 will eat.",
      },
      {
        heading: "My preferred time isn’t listed. Is the day full?",
        text: "Ask us about the specific time. For example, if you’re hoping for a 5 pm birthday dinner, send us the date, city, group size and whether you could start half an hour earlier or later. We’ll check before you plan around that time.",
      },
    ],
    next: { label: "Request a quote", href: "/quote" },
    related: "hibachi-chef-arrival-party-length",
  },
  {
    category: "Booking your date", date, coverImage: family,
    slug: "hibachi-party-guest-count-changes",
    title: "Can I book hibachi before everyone has RSVP’d?",
    excerpt: `Yes. Estimate your group now and adjust the meal count through the day before your party. On the day of the party, you can increase the meal count but can’t reduce it. The $${MINIMUM_SPEND} minimum still applies.`,
    sections: [
      {
        heading: "Ten people said yes. Four might come.",
        text: "If ten are coming and you expect two of the four maybes, use twelve as your estimate. Split that number into adults and kids ages 5–12 on the form. You only need one quote for the group.",
      },
      {
        heading: "How do I change the guest count?",
        text: "Send the new total and a breakdown by age group, plus any changes to the protein choices. Tell us whether the number of chairs and place settings also needs to change. We confirm rental changes separately.",
      },
      {
        heading: "A text for your group",
        text: "“I’m finalizing dinner. How many adults and teens 13+, kids ages 5–12 and little ones under 5 are coming with you? Please send me two protein choices for each adult and each child ages 5–12.”",
      },
    ],
    next: { label: "Start with an estimate", href: "/quote" },
    related: "hibachi-at-home-kids-prices",
  },
  {
    category: "Booking your date", date, coverImage: meal,
    slug: "hibachi-at-home-balance-tip",
    title: "When do I pay for hibachi, and is the tip included?",
    excerpt: "For parties booked directly with Real Hibachi, the remaining balance is due on the day of the party. Gratuity is separate. A tip of 20–25% for the chef is customary.",
    sections: [
      {
        heading: "Which amount should we use to split the bill?",
        text: "Check your latest invoice for the balance and any changes to the menu or rentals. For a group splitting the bill, use that updated figure instead of the first estimate you shared in the group chat.",
      },
      {
        heading: "How do we avoid tipping twice?",
        text: "Pick one person to handle the group tip. Check whether anyone has already added a gratuity or tipped the chef in person before collecting money from the rest of the table.",
      },
      {
        heading: "Booked through another platform?",
        text: "Use that reservation’s payment instructions and receipt. If a charge looks unfamiliar, ask for clarification before paying again.",
      },
    ],
    next: { label: "Ask about a booking", href: "/contact" },
    related: "hibachi-at-home-small-group-minimum",
  },
  {
    category: "Party day", date, coverImage: grill,
    slug: "hibachi-chef-arrival-party-length",
    title: "When does the hibachi chef arrive, and how long is dinner?",
    excerpt: "Your chef usually arrives 10–30 minutes before the start time. The cooking show and dinner together take about 90 minutes. Table rentals need extra setup time.",
    sections: [
      {
        heading: "If you book a 6 pm dinner",
        text: "Have guests arrive by 5:45 so everyone can be seated when cooking starts. Food comes off the grill in stages. Around 7:30 is a reasonable time to plan cake or a toast, with a little flexibility for group size and the menu.",
      },
      {
        heading: "What should I have ready?",
        text: "Clear a flat outdoor cooking area and the path from parking to the grill spot. The chef brings the grill, propane and ingredients. No outlet or water hookup is needed. If you’re using your own tables and dishes, set them out ahead of time.",
      },
      {
        heading: "What does the chef clean up?",
        text: "After the last plates go out, the chef cleans the cooking station and packs up. You can keep spending time with your guests. If you rented seating, check the pickup timing when planning dessert.",
      },
    ],
    next: { label: "Check your space", href: "/blog/will-hibachi-work-in-my-space" },
    related: "hibachi-tables-chairs-place-settings",
  },
  {
    category: "Party day", date, coverImage: backyard,
    slug: "rain-outdoor-hibachi-party",
    title: "What if it rains on the day of my hibachi party?",
    excerpt: "Guests can eat indoors while the chef cooks outside. If you’re expecting rain, ask us to check your outdoor setup before the party. The grill stays outdoors.",
    sections: [
      {
        heading: "Can I use a covered patio?",
        text: "Send a wide photo of the outdoor area, including the roof, open sides and path to the dining table. Tell us what cover you have. If your plan needs a canopy, you’ll need to arrange it with the venue or supply it yourself.",
      },
      {
        heading: "Can I reschedule because of the weather?",
        text: `For a direct Real Hibachi booking, you can move your date at no charge with at least ${FREE_CHANGE_HOURS} hours’ notice. For a Saturday dinner at 6 pm, contact us by Thursday at 6 pm. If the forecast changes later, contact us right away to discuss the options. Cancellation terms are separate.`,
      },
    ],
    next: { label: "Read the cancellation policy", href: "/faq#book" },
    related: "vacation-rental-hibachi-host-permission",
  },
  {
    category: "Party day", date, coverImage: backyard,
    slug: "vacation-rental-hibachi-host-permission",
    title: "Can I have a hibachi chef at a Palm Springs vacation rental?",
    excerpt: "Check with the host before booking a chef. Even if the rental has a barbecue, the house rules may treat an outside chef with a portable propane grill differently.",
    sections: [
      {
        heading: "A message you can send your host",
        text: "“We’d like to have a private hibachi dinner on the patio. We have 8 overnight guests and 4 friends joining just for dinner. Can a chef bring a propane grill? Does the chef count toward the property limit? Where can the chef cook, and what time should cleanup finish?”",
      },
      {
        heading: "What else should I check?",
        text: "Replace the example numbers with your actual group size. Ask about parking, gate access, outside vendors and whether flame tricks are allowed. Get the host’s written answer and check any property or local restrictions that apply.",
      },
      {
        heading: "Before you choose a time",
        text: "Allow for setup and cleanup as well as dinner. If the house has an early cutoff or a narrow side gate, share that with us when you ask about the date.",
      },
    ],
    next: { label: "Explore Palm Springs hibachi", href: "/hibachi-at-home/palm-springs" },
    related: "hibachi-chef-arrival-party-length",
  },
]
