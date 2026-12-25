import { pricing } from "@/config/pricing"

// Shared FAQ content: rendered on /faq and emitted as FAQPage JSON-LD so
// search engines and AI assistants read exactly what users see.
export const faqItems = [
  {
    question: "How much does your hibachi experience cost?",
    answer: `Base rate: $${pricing.packages.basic.perPerson.toFixed(2)} per adult (minimum $${pricing.packages.basic.minimum} total)

Kids: $${pricing.children.basic.toFixed(2)} for ages 5-12, and kids under 5 eat free

Weekday Special (Mon–Thu, any party size, excluding holiday periods): $54.90 per adult, $27.45 per child, plus a free appetizer of your choice (gyoza, edamame or spring rolls)

Gratuity: 20–25% of the final bill is customary

Travel fee: first 50 miles free, then $1 per mile — shown in your quote before you pay

Payment: cash or card — the balance is paid on the day of your party.`,
  },
  {
    question: "Do you offer military, nurse, teacher, or first-responder discounts?",
    answer:
      "Yes — our Appreciation Program honors a different service community every season: veterans & active military, nurses & healthcare workers, teachers & school staff, and firefighters, EMTs & first responders each take a turn, with $50 off your party while their window is active. Check the current honoree on the quote page, mention it when you book, and show your work badge or service ID to your chef. $599+ parties, one per booking; stacks with the Weekday Special but not with other dollar-off offers.",
  },
  {
    question: "Can you provide tables and chairs?",
    answer:
      "Yes! We offer table, chair, and tablecloth rental at $10 per person: 6-foot folding tables, one for every 4 guests, and a chair for each guest. Your chef arranges the tables on site to fit your space. Place settings are separate at $5 per person: two plates, a knife, fork and spoon, and a napkin for each guest (please bring your own cups), and chopsticks come at no extra charge if you ask for them. If you'd rather supply your own tables, chairs, and tableware, that's fine too—just let us know in advance.",
  },
  {
    question: "When will the chef arrive?",
    answer:
      "Your chef pulls up 10–30 minutes before the start time you chose — closer to 30 for bigger parties — unloads, lays the mat, sets the grill and connects the propane. By your start time the grill is hot and the ingredients are out.",
  },
  {
    question: "What do you need from us on the day? Do you need an outlet?",
    answer:
      "Nothing but the spot. Your chef arrives 10–30 minutes before start time, unloads, lays a waterproof, grease-proof mat, sets up the teppanyaki grill and connects the propane — no outlet, no power, no water hookup. If you booked tables, chairs and utensils, we set those up too, and you do nothing but greet your guests; when the chef is ready, bring everyone over. If you're using your own tables and dishes, have them set before we arrive and we handle the rest. Something specific in mind — a birthday plate, a seating idea, a surprise? Tell us when you book, and if we can do it, we will.",
  },
  {
    question: "What if the chef doesn't show up?",
    answer:
      "If we have to cancel, we’ll contact you directly and give you first priority to rebook.",
  },
  {
    question: "How much food does each guest get?",
    answer: `Every adult guest gets 2 proteins plus all the sides - here are the exact portions, in writing:

- Chicken: 5 oz | Steak: 4.5 oz | Salmon: 4 oz | Shrimp: 5 jumbo, tail-off | Scallops: 4 oz jumbo (10/20 ct) | Filet mignon: 4.5 oz | Lobster tail: 4-5 oz
- Fried rice: 8 oz per person
- Grilled vegetables: 4 oz per person
- Side salad with ginger dressing: 1 per person

Kids 5-12 get half portions. Want extra? Extra portions of fried rice and vegetables are free — just tell us before the event so the chef preps and brings enough. Nobody leaves a Real Hibachi party hungry.

Want the fried rice loaded? Add shrimp or chicken to it for $10 each, and extra eggs are just $1 apiece.`,
  },
  {
    question: "Will the grill damage or dirty my patio?",
    answer:
      "No - protecting your home is part of the job. We place a protective tarp under the grill station at every party to shield your patio or ground from grease and heat, and before we leave we pack out our equipment and clean up the cooking area. Your patio looks the way we found it.",
  },
  {
    question: "Do you cook indoors?",
    answer:
      "All cooking is done outdoors—on patios, balconies, decks or under tents/awnings. (Feel free to arrange seating indoors, but our grill stays outside.)",
  },
  {
    question: "What's in your yum yum sauce and ginger dressing?",
    answer:
      "We make both ourselves, fresh every week.\n\n- Yum yum sauce: mayonnaise, orange juice, pineapple juice, lemon juice, sugar, garlic powder, paprika and black pepper. Contains egg.\n- Ginger dressing: fresh onion, carrot, ginger, celery, orange and lemon, blended with pineapple juice, applesauce, white vinegar, ketchup, soy sauce, oil, sugar and mayonnaise. Contains egg, soy and wheat.\n\nHave a guest who can't have one of these? Tell us when you book and your chef leaves that sauce off their plate.",
  },
  {
    question: "Do you use nuts or sesame?",
    answer:
      "We cannot promise a nut-free or sesame-free table, and we would rather say so than guess. The gyoza are a commercial product and contain sesame and wheat. We make our two sauces ourselves and neither recipe has nuts or sesame in it, but they are made from store-bought ingredients in a kitchen that is not allergen-free. Both sauces contain egg. Tell your booking agent about any allergy and we will check the labels of the products in use for your date and tell you honestly whether we can serve that guest safely.",
  },
  {
    question: "Can you handle gluten-free guests?",
    answer:
      "Absolutely. We've served many gluten-free diners. Tell us when you book and your chef cooks that guest's plate first, seasoned with salt and gluten-free soy sauce — no extra charge. Their salad comes without the ginger dressing, which is made with regular soy sauce. We do need the heads-up in advance, since our standard soy sauce is not gluten free.",
  },
  {
    question: "What about vegetarians or vegans?",
    answer:
      "We're happy to accommodate special dietary needs:\n\n- Vegetarian options include tofu and extra vegetables\n- Vegan meals can be prepared with plant-based ingredients\n- All special dietary meals are prepared at the same per-person rate\n\nPlease let us know about any dietary requirements when booking.",
  },
  {
    question: "Can guests bring their own protein?",
    answer: "For safety and pricing consistency, we ask that all proteins be provided by us. Thanks for understanding!",
  },
  {
    question: "How do I make a reservation?",
    answer:
      "Requesting a quote does not reserve your date. On our quote page, enter a US mobile number and email and agree to receive texts. Choose your date and start time, enter the city or ZIP code and estimate your guest count.\n\nTo reserve the date, choose “Lock your date” and finish that step. If you prefer to talk first, send a booking request and wait for our team to confirm. One booking covers your group.",
  },
  {
    question: "Can I get a hibachi quote before everyone has RSVP’d?",
    answer:
      "Yes. If 10 guests are confirmed and four are undecided, enter your best estimate once. Count adults (13+) and kids ages 5–12 separately. Kids under 5 eat free. You can update the count through the day before dinner. On the day, you can only add guests. The $599 minimum still applies.",
  },
  {
    question: "What should I ask my vacation rental host before booking hibachi?",
    answer:
      "For a rental in Palm Springs, La Quinta or elsewhere, ask your host in writing whether an outside chef can bring a propane grill and cook outdoors. Ask where the grill can go, whether flame tricks are allowed and when cleanup needs to finish. Give separate counts for overnight guests and dinner visitors, and ask whether the chef counts toward the property’s limit.",
  },
  {
    question: "Can I change the headcount after I book?",
    answer:
      "Yes. Locking the date holds the date, not a number — you can change your headcount freely up to the day before your party, and your total adjusts to match (the $599 minimum still applies). On the day of the party we can add guests but not remove them, because the food is already prepped. Need to move the date instead? Tell us at least 48 hours before and there's no charge.",
  },
  {
    question: "What is your cancellation policy?",
    answer:
      "Our cancellation policy includes the following terms:\n\n- Move your date at no cost with at least 48 hours' notice\n- If you cancel, what you paid to lock the date isn't refunded\n- Cancelling inside 48 hours adds a $190 late-cancellation fee, charged to the card you paid with\n- For rainy days, plan on a 10'x10' pop-up tent over the chef's station — you provide it, we do not supply tents\n- If the weather means moving your date, please let us know at least 48 hours beforehand",
  },
]
