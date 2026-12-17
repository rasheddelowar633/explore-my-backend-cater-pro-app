/**
 * Idempotent demo-data seeder — CONTRACT §8.
 *
 * Usage:  npm run seed
 *
 * Creates (only what is missing — safe to re-run):
 *   1. admin / manager / customer demo accounts (+ a second manager)
 *   2. 5 catering categories with images
 *   3. 9 packages (4-8 menu items each, realistic BDT prices, 3 featured)
 *   4. ~10 bookings across every status, incl. 2 completed+unpaid and
 *      2 completed+paid with matching transactions
 *   5. 4 approved testimonials
 *
 * Passwords are hashed by BetterAuth itself (auth.api.signUpEmail), so the
 * seeded accounts sign in exactly like real registrations.
 */
import { connectDB, closeDB, collections } from "./config/db.js";
import { auth } from "./auth/betterauth.js";
import { generateTxnId, normalizeMenuItems } from "./utils/transform.js";

/* ------------------------------------------------------------------ utils */

const IMG = (id, w = 900) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${w}&q=80`;

const day = 24 * 60 * 60 * 1000;
const daysFromNow = (n) => new Date(Date.now() + n * day);
const daysAgo = (n) => new Date(Date.now() - n * day);

/** Ensures a user exists with the given credentials + profile, returns the doc. */
async function ensureUser({ email, name, password, role, ...profile }) {
  const existing = await collections.user.findOne({ email });
  if (existing) {
    // Keep role/profile in sync on re-runs (never demote a real account silently
    // unless it is exactly our demo user — we only fill missing fields here).
    const sets = {};
    for (const [key, value] of Object.entries(profile)) {
      if (existing[key] === undefined || existing[key] === null || existing[key] === "") {
        sets[key] = value;
      }
    }
    if (Object.keys(sets).length > 0) {
      await collections.user.updateOne({ _id: existing._id }, { $set: sets });
      return collections.user.findOne({ _id: existing._id });
    }
    return existing;
  }

  const created = await auth.api.signUpEmail({
    body: { name, email, password },
    headers: {},
  });
  const createdEmail = created?.user?.email ?? email;
  await collections.user.updateOne(
    { email: createdEmail },
    { $set: { role, status: "active", ...profile, updatedAt: new Date() } }
  );
  return collections.user.findOne({ email: createdEmail });
}

async function ensureCategory({ name, slug, description, image }) {
  const existing = await collections.categories.findOne({ slug });
  if (existing) return existing;
  const doc = { name, slug, description, image, createdAt: new Date() };
  const res = await collections.categories.insertOne(doc);
  return { ...doc, _id: res.insertedId };
}

async function ensurePackage(pkg) {
  const existing = await collections.packages.findOne({ slug: pkg.slug });
  if (existing) return existing;
  const now = new Date();
  const doc = {
    ...pkg,
    menuItems: normalizeMenuItems(pkg.menuItems),
    status: "active",
    createdAt: now,
    updatedAt: now,
  };
  const res = await collections.packages.insertOne(doc);
  return { ...doc, _id: res.insertedId };
}

/* ------------------------------------------------------------------ data */

const CATEGORIES = [
  {
    name: "Wedding",
    slug: "wedding",
    description: "Grand wedding menus — from intimate nikah buffets to full reception feasts.",
    image: IMG("photo-1519225421980-715cb0215aed"),
  },
  {
    name: "Corporate",
    slug: "corporate",
    description: "Professional catering for meetings, conferences, launches and office events.",
    image: IMG("photo-1517457373958-b7bdd4587205"),
  },
  {
    name: "Birthday",
    slug: "birthday",
    description: "Celebration packages for kids' parties, milestone birthdays and surprise events.",
    image: IMG("photo-1530103862676-de8c9debad1d"),
  },
  {
    name: "Outdoor",
    slug: "outdoor",
    description: "Open-air BBQs, garden parties and picnics with on-site cooking and service.",
    image: IMG("photo-1478146896981-b80fe463b330"),
  },
  {
    name: "Family Gathering",
    slug: "family-gathering",
    description: "Warm homestyle menus for reunions, anniversaries and get-togethers.",
    image: IMG("photo-1511795409834-ef04bbd61622"),
  },
];

const PACKAGES = [
  {
    name: "Royal Wedding Feast",
    slug: "royal-wedding-feast",
    description:
      "A grand 8-course reception menu with live cooking stations, premium proteins, mocktails and a dedicated service crew — built for 100+ guest weddings.",
    categoryIdKey: "wedding",
    image: IMG("photo-1555244162-803834f70033"),
    pricePerPerson: 1450,
    minGuests: 100,
    additionalInfo:
      "Includes crockery, cutlery, chafing dishes and 1 service supervisor per 25 guests. Customizable up to 7 days before the event.",
    featured: true,
    manager: "manager",
    menuItems: [
      { name: "Chicken Korma", foodCategory: "Main Course", description: "Slow-cooked chicken in a rich onion-yoghurt gravy." },
      { name: "Beef Tehari", foodCategory: "Rice & Biryani", description: "Fragrant beef and rice cooked together with whole spices." },
      { name: "Mutton Rezala", foodCategory: "Main Course", description: "Tender mutton in a subtle white-pepper sauce." },
      { name: "Fish Curry (Rui)", foodCategory: "Main Course", description: "Classic Bengali fish curry with mustard oil." },
      { name: "Vegetable Pulao", foodCategory: "Rice & Biryani", description: "Basmati rice with peas, carrots and fried onions." },
      { name: "Shami Kebab", foodCategory: "Appetizer", description: "Lentil and minced-meat patties, pan-fried." },
      { name: "Firni", foodCategory: "Dessert", description: "Silky rice pudding set in earthen pots." },
      { name: "Sharbat & Soft Drinks", foodCategory: "Beverage", description: "Rose sharbat, lime soda and chilled soft drinks." },
    ],
  },
  {
    name: "Classic Nikah Buffet",
    slug: "classic-nikah-buffet",
    description:
      "An elegant buffet for daytime nikah ceremonies — 6 dishes, live paratha station and a dessert counter, served by uniformed staff.",
    categoryIdKey: "wedding",
    image: IMG("photo-1467003909585-2f8a72700288"),
    pricePerPerson: 950,
    minGuests: 60,
    additionalInfo: "Buffet setup with warmers and signage. Two serving staff per 40 guests.",
    featured: false,
    manager: "manager",
    menuItems: [
      { name: "Polao Rice", foodCategory: "Rice & Biryani", description: "Buttery aromatic rice with raisins and cashews." },
      { name: "Chicken Roast", foodCategory: "Main Course", description: "Gently spiced roasted chicken quarters." },
      { name: "Beef Bhuna", foodCategory: "Main Course", description: "Dry-cooked beef in caramelised onion masala." },
      { name: "Salad Platter", foodCategory: "Appetizer", description: "Fresh cucumber, tomato and onion with lime." },
      { name: "Jilapi", foodCategory: "Dessert", description: "Crisp hot syrup-soaked spirals." },
      { name: "Lemon Mint Cooler", foodCategory: "Beverage", description: "Chilled mint-lemonade with basil seeds." },
    ],
  },
  {
    name: "Corporate Executive Lunch",
    slug: "corporate-executive-lunch",
    description:
      "A tidy plated lunch for board meetings and client visits — 5 courses, on-time delivery and minimal footprint in your meeting room.",
    categoryIdKey: "corporate",
    image: IMG("photo-1414235077428-338989a2e8c0"),
    pricePerPerson: 650,
    minGuests: 30,
    additionalInfo: "Delivered hot in insulated boxes. Invoicing available for companies.",
    featured: true,
    manager: "manager",
    menuItems: [
      { name: "Grilled Chicken Breast", foodCategory: "Main Course", description: "Herb-marinated chicken with pan jus." },
      { name: "Butter Naan", foodCategory: "Snack", description: "Soft tandoor naan brushed with butter." },
      { name: "Vegetable Curry", foodCategory: "Main Course", description: "Seasonal vegetables in light tomato sauce." },
      { name: "Steamed Rice", foodCategory: "Rice & Biryani", description: "Plain fragrant steamed rice." },
      { name: "Chocolate Mousse", foodCategory: "Dessert", description: "Individual cups of dark chocolate mousse." },
    ],
  },
  {
    name: "Conference Tea & Snacks",
    slug: "conference-tea-snacks",
    description:
      "All-day refreshment package — two tea breaks with savouries, plus a light lunch. Perfect for seminars and training days.",
    categoryIdKey: "corporate",
    image: IMG("photo-1517248135467-4c7edcad34c4"),
    pricePerPerson: 450,
    minGuests: 20,
    additionalInfo: "Includes disposable-free crockery, water station and a service attendant.",
    featured: false,
    manager: "manager2",
    menuItems: [
      { name: "Masala Tea", foodCategory: "Beverage", description: "Milk tea brewed with cardamom and ginger." },
      { name: "Chicken Sandwich", foodCategory: "Snack", description: "Whole-wheat sandwiches with shredded chicken." },
      { name: "Samosa (2 pcs)", foodCategory: "Appetizer", description: "Crisp pastry with spiced potato filling." },
      { name: "Fresh Fruit Platter", foodCategory: "Dessert", description: "Seasonal cut fruits on ice." },
    ],
  },
  {
    name: "Birthday Bash Package",
    slug: "birthday-bash-package",
    description:
      "Everything for a proper birthday — themed table setup, 6 party dishes, cake-cutting station and a host to keep the flow going.",
    categoryIdKey: "birthday",
    image: IMG("photo-1530103862676-de8c9debad1d"),
    pricePerPerson: 750,
    minGuests: 25,
    additionalInfo: "Theme colours chosen at booking. Cake not included but cutting service is.",
    featured: true,
    manager: "manager2",
    menuItems: [
      { name: "Chicken Nuggets", foodCategory: "Appetizer", description: "Golden crumbed nuggets with dips." },
      { name: "French Fries", foodCategory: "Snack", description: "Crisp fries with masala dust." },
      { name: "Spaghetti Bolognese", foodCategory: "Main Course", description: "Pasta with a mild meat sauce kids love." },
      { name: "Mini Burgers", foodCategory: "Main Course", description: "Sliders with lettuce and cheese." },
      { name: "Birthday Cake Slices", foodCategory: "Dessert", description: "Vanilla-chocolate checkerboard slices." },
      { name: "Fruit Punch", foodCategory: "Beverage", description: "Non-carbonated mixed-fruit punch." },
    ],
  },
  {
    name: "Kids' Party Treats",
    slug: "kids-party-treats",
    description:
      "A light, kid-friendly finger-food menu with colourful presentation — ideal for birthdays under 10 and school celebrations.",
    categoryIdKey: "birthday",
    image: IMG("photo-1527529482837-4698179dc6ce"),
    pricePerPerson: 550,
    minGuests: 20,
    additionalInfo: "All items mild-spiced. Allergy notes collected a week before the event.",
    featured: false,
    manager: "manager2",
    menuItems: [
      { name: "Chicken Popcorn", foodCategory: "Appetizer", description: "Bite-sized crispy chicken pieces." },
      { name: "Cheese Toasties", foodCategory: "Snack", description: "Grilled bread with melted cheese." },
      { name: "Butter Pasta", foodCategory: "Main Course", description: "Penne tossed in butter and herbs." },
      { name: "Ice Cream Cup", foodCategory: "Dessert", description: "Vanilla and chocolate scoops in cups." },
      { name: "Orange Juice", foodCategory: "Beverage", description: "Fresh-squeezed, lightly diluted." },
    ],
  },
  {
    name: "Garden Outdoor BBQ",
    slug: "garden-outdoor-bbq",
    description:
      "Live charcoal BBQ at your venue — skewers grilled on site, sides in insulated boxes and a 4-person cooking crew.",
    categoryIdKey: "outdoor",
    image: IMG("photo-1555939594-58e7a3833088"),
    pricePerPerson: 850,
    minGuests: 40,
    additionalInfo: "Requires a 3x3m shaded cooking area. Gas and charcoal supplied by us.",
    featured: false,
    manager: "manager",
    menuItems: [
      { name: "Chicken Seekh Kebab", foodCategory: "Appetizer", description: "Minced chicken skewers off the grill." },
      { name: "Beef Steak Bites", foodCategory: "Main Course", description: "Pepper-crusted beef, cut and served hot." },
      { name: "Grilled Vegetable Skewers", foodCategory: "Main Course", description: "Capsicum, onion and mushroom with herbs." },
      { name: "Garlic Bread", foodCategory: "Snack", description: "Toasted bread with garlic butter." },
      { name: "Coleslaw", foodCategory: "Appetizer", description: "Creamy cabbage and carrot slaw." },
      { name: "Iced Lemon Tea", foodCategory: "Beverage", description: "Fresh-brewed tea over ice." },
    ],
  },
  {
    name: "Picnic Family Gathering",
    slug: "picnic-family-gathering",
    description:
      "A fuss-free picnic spread packed in eco-friendly boxes — mains, sides, snacks and drinks for a relaxed day outdoors.",
    categoryIdKey: "family-gathering",
    image: IMG("photo-1478146896981-b80fe463b330"),
    pricePerPerson: 600,
    minGuests: 30,
    additionalInfo: "Delivered to picnic spots inside city limits. Biodegradable packaging included.",
    featured: false,
    manager: "manager2",
    menuItems: [
      { name: "Chicken Fried Rice", foodCategory: "Rice & Biryani", description: "Wok-tossed rice with egg and chicken." },
      { name: "Chili Chicken", foodCategory: "Main Course", description: "Sweet-and-spicy glossy chicken chunks." },
      { name: "Beef Cutlet", foodCategory: "Appetizer", description: "Crisp croquette-style cutlets." },
      { name: "Garden Salad", foodCategory: "Appetizer", description: "Leafy salad with vinaigrette." },
      { name: "Cupcakes (assorted)", foodCategory: "Dessert", description: "Vanilla and chocolate cupcakes." },
    ],
  },
  {
    name: "Traditional Family Feast",
    slug: "traditional-family-feast",
    description:
      "The full Bengali spread — beef, chicken, fish, pulao, borhani and dessert — served family-style for reunions and anniversaries.",
    categoryIdKey: "family-gathering",
    image: IMG("photo-1585937421612-70a008356fbe"),
    pricePerPerson: 1050,
    minGuests: 50,
    additionalInfo: "Served in chafing dishes with live rice station. Extra servers available at ৳600 each.",
    featured: false,
    manager: "manager",
    menuItems: [
      { name: "Beef Tehari", foodCategory: "Rice & Biryani", description: "Signature one-pot beef rice." },
      { name: "Kala Vuna", foodCategory: "Main Course", description: "Dark, rich slow-cooked beef curry." },
      { name: "Chicken Bhuna", foodCategory: "Main Course", description: "Dry chicken curry with roasted spices." },
      { name: "Hilsa Paturi", foodCategory: "Main Course", description: "Mustard-steamed hilsa in banana leaf (seasonal)." },
      { name: "Borhani", foodCategory: "Beverage", description: "Salted yoghurt drink with mint." },
      { name: "Mishti Doi", foodCategory: "Dessert", description: "Caramelised baked yoghurt." },
      { name: "Pitha Platter", foodCategory: "Dessert", description: "Assorted traditional rice cakes." },
    ],
  },
];

const TESTIMONIALS = [
  {
    name: "Farhana Rahman",
    role: "Bride, Wedding at Radisson",
    rating: 5,
    comment:
      "CaterPro made comparing caterers painless. Spice Route delivered the Royal Wedding Feast exactly as listed — our guests are still talking about the mutton rezala.",
    image: IMG("photo-1544005313-94ddf0286df2", 200),
  },
  {
    name: "Tanvir Ahmed",
    role: "HR Manager, Grameenphone",
    rating: 5,
    comment:
      "We book every quarterly town hall through CaterPro. Pricing is transparent per person and payment only happens after the event — exactly what finance wants.",
    image: IMG("photo-1507003211169-0a1dd7228f2d", 200),
  },
  {
    name: "Mahin Chowdhury",
    role: "Father of two, Dhaka",
    rating: 4,
    comment:
      "Booked the Birthday Bash for my daughter's 7th. The manager confirmed within an hour and the live station was a hit. Would have liked more dessert options.",
    image: IMG("photo-1500648767791-00dcc994a43e", 200),
  },
  {
    name: "Sabina Yasmin",
    role: "Family reunion organiser",
    rating: 5,
    comment:
      "The pay-after-service model gave us confidence. The event completed, we reviewed the food, then paid — no advance, no hassle.",
    image: IMG("photo-1438761681033-6461ffad8d80", 200),
  },
];

/* --------------------------------------------------------------- bookings */

function buildBookings({ customer, manager1, manager2, packages: pkgs }) {
  const bySlug = (slug) => pkgs.find((p) => p.slug === slug);

  const make = ({
    pkg,
    manager,
    status,
    paymentStatus = "unpaid",
    eventOffset,
    createdOffset,
    guests,
    eventType,
    location,
    specialInstructions = "",
    statusTrail,
    paymentId,
  }) => {
    const totalAmount = pkg.pricePerPerson * guests;
    const createdAt = daysAgo(createdOffset);
    const eventDate = new Date(Date.now() + eventOffset * day).toISOString();

    return {
      customerId: customer._id,
      customerName: customer.name,
      customerEmail: customer.email,
      customerPhone: customer.phone ?? "01712345678",
      packageId: pkg._id,
      packageSnapshot: {
        name: pkg.name,
        image: pkg.image ?? null,
        pricePerPerson: pkg.pricePerPerson,
        categoryName: pkg.categoryName ?? null,
        menuItems: pkg.menuItems ?? [],
        minGuests: pkg.minGuests,
      },
      managerId: manager._id,
      managerName: manager.businessName || manager.name,
      eventType,
      eventDate,
      location,
      guests,
      totalAmount,
      specialInstructions,
      status,
      paymentStatus,
      ...(paymentId ? { paymentId } : {}),
      statusHistory: statusTrail.map(([st, offset, note]) => ({
        status: st,
        at: daysAgo(offset),
        byUserId: st === "pending" ? customer._id : manager._id,
        byName: st === "pending" ? customer.name : manager.name,
        ...(note ? { note } : {}),
      })),
      flagged: false,
      createdAt,
      updatedAt: daysAgo(createdOffset),
    };
  };

  return [
    make({
      pkg: bySlug("royal-wedding-feast"),
      manager: manager1,
      status: "pending",
      eventOffset: 34,
      createdOffset: 2,
      guests: 150,
      eventType: "Wedding Reception",
      location: "Sonargaon Hotel, Dhaka",
      specialInstructions: "Need a separate dessert table and a Jain-friendly corner.",
      statusTrail: [["pending", 2]],
    }),
    make({
      pkg: bySlug("corporate-executive-lunch"),
      manager: manager1,
      status: "confirmed",
      eventOffset: 9,
      createdOffset: 6,
      guests: 45,
      eventType: "Board Meeting Lunch",
      location: "Gulshan-2 Corporate Office",
      specialInstructions: "Deliver by 12:30 sharp; 3 vegetarian plates required.",
      statusTrail: [
        ["pending", 6],
        ["confirmed", 5, "Client confirmed by phone"],
      ],
    }),
    make({
      pkg: bySlug("birthday-bash-package"),
      manager: manager2,
      status: "preparation",
      eventOffset: 4,
      createdOffset: 11,
      guests: 35,
      eventType: "Kids Birthday Party",
      location: "Banani Community Centre",
      specialInstructions: "Theme: dinosaurs. One child has a nut allergy.",
      statusTrail: [
        ["pending", 11],
        ["confirmed", 10],
        ["preparation", 1, "Menu locked, shopping done"],
      ],
    }),
    make({
      pkg: bySlug("garden-outdoor-bbq"),
      manager: manager1,
      status: "in_progress",
      eventOffset: 0,
      createdOffset: 15,
      guests: 60,
      eventType: "Office Outing BBQ",
      location: "Ashulia Garden Resort",
      specialInstructions: "Crew arrived at 3 PM, grilling starts at 5 PM.",
      statusTrail: [
        ["pending", 15],
        ["confirmed", 13],
        ["preparation", 3],
        ["in_progress", 0, "On-site team cooking now"],
      ],
    }),
    make({
      pkg: bySlug("classic-nikah-buffet"),
      manager: manager1,
      status: "completed",
      eventOffset: -6,
      createdOffset: 24,
      guests: 80,
      eventType: "Nikah Ceremony",
      location: "Dhanmondi Community Hall",
      statusTrail: [
        ["pending", 24],
        ["confirmed", 22],
        ["preparation", 9],
        ["in_progress", 7],
        ["completed", 6, "Event delivered, awaiting payment"],
      ],
    }),
    make({
      pkg: bySlug("picnic-family-gathering"),
      manager: manager2,
      status: "completed",
      eventOffset: -3,
      createdOffset: 18,
      guests: 40,
      eventType: "Family Reunion Picnic",
      location: "Gazipur National Park",
      statusTrail: [
        ["pending", 18],
        ["confirmed", 16],
        ["preparation", 6],
        ["in_progress", 4],
        ["completed", 3, "Delivered — invoice sent"],
      ],
    }),
    make({
      pkg: bySlug("corporate-executive-lunch"),
      manager: manager1,
      status: "completed",
      paymentStatus: "paid",
      eventOffset: -14,
      createdOffset: 30,
      guests: 50,
      eventType: "Client Briefing Lunch",
      location: "Motijheel Office Tower",
      statusTrail: [
        ["pending", 30],
        ["confirmed", 28],
        ["preparation", 17],
        ["in_progress", 15],
        ["completed", 14],
      ],
    }),
    make({
      pkg: bySlug("traditional-family-feast"),
      manager: manager1,
      status: "completed",
      paymentStatus: "paid",
      eventOffset: -21,
      createdOffset: 40,
      guests: 70,
      eventType: "Golden Anniversary Dinner",
      location: "Uttara Sector-7 Residence",
      statusTrail: [
        ["pending", 40],
        ["confirmed", 38],
        ["preparation", 25],
        ["in_progress", 23],
        ["completed", 21],
      ],
    }),
    make({
      pkg: bySlug("kids-party-treats"),
      manager: manager2,
      status: "rejected",
      eventOffset: 12,
      createdOffset: 8,
      guests: 25,
      eventType: "School Farewell",
      location: "Baridhara School Auditorium",
      statusTrail: [
        ["pending", 8],
        ["rejected", 7, "Kitchen fully booked that date"],
      ],
    }),
    make({
      pkg: bySlug("conference-tea-snacks"),
      manager: manager2,
      status: "cancelled",
      eventOffset: 7,
      createdOffset: 12,
      guests: 30,
      eventType: "Training Workshop",
      location: "Mohakhali Office Complex",
      statusTrail: [
        ["pending", 12],
        ["cancelled", 9, "Cancelled by customer — event postponed"],
      ],
    }),
  ];
}

/* ------------------------------------------------------------------- run */

async function seed() {
  console.log("[seed] connecting to MongoDB…");
  await connectDB();

  /* ---------- 1. users ---------- */
  const admin = await ensureUser({
    email: "admin@caterpro.com",
    name: "CaterPro Admin",
    password: "Admin@123",
    role: "admin",
    phone: "01700000001",
    address: "Dhaka, Bangladesh",
    businessImage: "",
  });

  const manager1 = await ensureUser({
    email: "manager@caterpro.com",
    name: "Rahim Uddin",
    password: "Manager@123",
    role: "manager",
    phone: "01711111111",
    address: "Gulshan-1, Dhaka",
    businessName: "Spice Route Caterers",
    businessDescription:
      "Spice Route Caterers has served weddings and corporate events across Dhaka since 2015 — known for live cooking stations and traditional Bengali menus.",
    businessImage: IMG("photo-1414235077428-338989a2e8c0", 400),
    managerRequest: "approved",
  });

  const manager2 = await ensureUser({
    email: "manager2@caterpro.com",
    name: "Sabbir Khan",
    password: "Manager@123",
    role: "manager",
    phone: "01722222222",
    address: "Banani, Dhaka",
    businessName: "Royal Feast Catering",
    businessDescription:
      "Royal Feast Catering specialises in birthdays, corporate tea breaks and outdoor BBQs with a young, energetic service crew.",
    businessImage: IMG("photo-1555939594-58e7a3833088", 400),
    managerRequest: "approved",
  });

  const customer = await ensureUser({
    email: "customer@caterpro.com",
    name: "Nusrat Jahan",
    password: "Customer@123",
    role: "customer",
    phone: "01733333333",
    address: "Dhanmondi, Dhaka",
  });

  if (!admin || !manager1 || !manager2 || !customer) {
    throw new Error("Could not create the demo accounts");
  }

  /* ---------- 2. categories ---------- */
  const categories = [];
  for (const cat of CATEGORIES) {
    categories.push(await ensureCategory(cat));
  }
  const categoryBySlug = Object.fromEntries(categories.map((c) => [c.slug, c]));

  /* ---------- 3. packages ---------- */
  const packages = [];
  for (const p of PACKAGES) {
    const category = categoryBySlug[p.categoryIdKey];
    const owner = p.manager === "manager2" ? manager2 : manager1;
    packages.push(
      await ensurePackage({
        name: p.name,
        slug: p.slug,
        description: p.description,
        categoryId: category._id,
        categoryName: category.name,
        image: p.image,
        pricePerPerson: p.pricePerPerson,
        minGuests: p.minGuests,
        additionalInfo: p.additionalInfo,
        featured: p.featured,
        menuItems: p.menuItems,
        managerId: owner._id,
        managerName: owner.name,
        businessName: owner.businessName ?? null,
      })
    );
  }

  /* ---------- 4. bookings + transactions ---------- */
  const existingBookings = await collections.bookings.countDocuments({});
  if (existingBookings === 0) {
    const demoBookings = buildBookings({
      customer,
      manager1,
      manager2,
      packages: packages.map((p) => ({ ...p, categoryName: p.categoryName })),
    });

    const now = new Date();
    for (const b of demoBookings) {
      const res = await collections.bookings.insertOne({ ...b, createdAt: b.createdAt, updatedAt: now });
      const bookingId = res.insertedId;

      // Matching transaction for paid bookings (server-verified demo payments).
      if (b.paymentStatus === "paid") {
        await collections.transactions.insertOne({
          txnId: generateTxnId(),
          bookingId,
          customerId: b.customerId,
          customerName: b.customerName,
          managerId: b.managerId,
          amount: b.totalAmount,
          currency: "BDT",
          method: "demo",
          gateway: "demo",
          status: "paid",
          gatewayPayload: { mode: "demo", seeded: true },
          createdAt: new Date(b.updatedAt.getTime() + day),
          paidAt: new Date(b.updatedAt.getTime() + day),
        });
      }
    }
    console.log(`[seed] created ${demoBookings.length} bookings (+ paid transactions)`);
  } else {
    console.log(`[seed] ${existingBookings} bookings already exist — skipping demo bookings`);
  }

  /* ---------- 5. testimonials ---------- */
  const existingTestimonials = await collections.testimonials.countDocuments({});
  if (existingTestimonials === 0) {
    await collections.testimonials.insertMany(
      TESTIMONIALS.map((t) => ({ ...t, approved: true, createdAt: new Date() }))
    );
    console.log(`[seed] created ${TESTIMONIALS.length} testimonials`);
  }

  /* ---------- summary ---------- */
  const [userCount, pkgCount, catCount, bookingCount, txnCount, testCount] = await Promise.all([
    collections.user.countDocuments({}),
    collections.packages.countDocuments({}),
    collections.categories.countDocuments({}),
    collections.bookings.countDocuments({}),
    collections.transactions.countDocuments({}),
    collections.testimonials.countDocuments({}),
  ]);

  console.log("\n==============================================");
  console.log(" CaterPro seed complete");
  console.log("==============================================");
  console.log(` users: ${userCount} | categories: ${catCount} | packages: ${pkgCount}`);
  console.log(` bookings: ${bookingCount} | transactions: ${txnCount} | testimonials: ${testCount}`);
  console.log("----------------------------------------------");
  console.log(" Test credentials:");
  console.log("   Admin    admin@caterpro.com    / Admin@123");
  console.log("   Manager  manager@caterpro.com  / Manager@123  (Spice Route Caterers)");
  console.log("   Manager2 manager2@caterpro.com / Manager@123  (Royal Feast Catering)");
  console.log("   Customer customer@caterpro.com / Customer@123");
  console.log("==============================================\n");
}

seed()
  .catch((err) => {
    console.error("[seed] failed:", err?.message || err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDB().catch(() => {});
    // better-auth keeps no timers, but exit explicitly if anything lingers.
    process.exit(process.exitCode ?? 0);
  });
