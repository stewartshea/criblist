// template-gallery.ts
// The built-in template gallery: a code-defined, read-only catalog of curated
// household, seasonal, travel and life workflows.
//
// Built-ins are never written to the database — they update cleanly with a
// release and cannot be mutated directly (PATCH/DELETE/sync return 403,
// instructing the caller to copy/customize). Every entry uses the exact same
// blueprint schema as a custom template, curated icon slugs from
// `web/src/lib/icons.ts` (never OS emojis), and semantic color tokens
// ('primary' | 'accent' | 'ok' | 'danger' | 'ink' | null — never a hex).
import type {
  TemplateBlueprint,
  TemplateColumn,
  TemplateRecord,
  TemplateTask,
} from './templates';

export const TEMPLATE_CATEGORIES = [
  'Seasonal & Home',
  'Travel & Packing',
  'Routines',
  'Hosting & Events',
  'Household Projects',
] as const;

interface TaskSeed {
  title: string;
  notes?: string | null;
  priority?: TemplateTask['priority'];
  labels?: string[];
  /** Portable custom field values keyed by field `key` (e.g. `{ cost: 65 }`). */
  customFields?: TemplateTask['customFields'];
  columnIndex?: number | null;
  dueOffsetDays?: number | null;
  subtasks?: Array<string | { title: string; position?: number }>;
}

/** Fill a task seed's optional fields so the blueprint matches the schema. */
function task(seed: TaskSeed): TemplateTask {
  return {
    title: seed.title,
    notes: seed.notes ?? null,
    priority: seed.priority ?? 'normal',
    labels: seed.labels ?? [],
    customFields: seed.customFields ?? {},
    columnIndex: seed.columnIndex ?? null,
    dueOffsetDays: seed.dueOffsetDays ?? null,
    subtasks: (seed.subtasks ?? []).map((sub, index) =>
      typeof sub === 'string'
        ? { title: sub, position: index }
        : { title: sub.title, position: sub.position ?? index },
    ),
  };
}

interface TemplateSeed {
  id: string;
  title: string;
  description: string;
  category: string;
  kind: 'list' | 'project';
  icon: string;
  color: TemplateRecord['color'];
  defaultView?: 'list' | 'board';
  sortMode?: TemplateRecord['sortMode'];
  customFields?: TemplateBlueprint['customFields'];
  columns?: TemplateColumn[];
  tasks: TaskSeed[];
}

function builtin(seed: TemplateSeed): TemplateRecord {
  const blueprint: TemplateBlueprint = {
    columns: seed.columns ?? [],
    tasks: seed.tasks.map(task),
    customFields: seed.customFields ?? [],
  };
  return {
    id: seed.id,
    isBuiltIn: true,
    title: seed.title,
    description: seed.description,
    category: seed.category,
    kind: seed.kind,
    icon: seed.icon,
    color: seed.color,
    visibility: 'family',
    ownerUserId: null,
    defaultView: seed.defaultView ?? (seed.kind === 'project' ? 'board' : 'list'),
    sortMode: seed.sortMode ?? 'manual',
    sourceBuiltinId: null,
    position: 0,
    blueprint,
    taskCount: blueprint.tasks.length,
    subtaskCount: blueprint.tasks.reduce((n, t) => n + t.subtasks.length, 0),
    createdAt: null,
    updatedAt: null,
  };
}

function columns(...titles: string[]): TemplateColumn[] {
  return titles.map((title, index) => ({ title, position: index }));
}

export const BUILTIN_TEMPLATES: TemplateRecord[] = [
  builtin({
    id: 'builtin:fall-winter-home-maintenance',
    title: 'Fall / Winter Home Maintenance',
    description:
      'Button the house up before the cold: gutters, exterior water, heating, and safety checks.',
    category: 'Seasonal & Home',
    kind: 'list',
    icon: 'wrench',
    color: 'primary',
    tasks: [
      {
        title: 'Clean gutters and downspouts',
        notes: 'After the leaves fall. Flush the downspouts and check for sagging.',
        labels: ['exterior'],
        dueOffsetDays: 7,
        subtasks: ['Clear roof valleys', 'Flush downspouts', 'Check gutter guards'],
      },
      {
        title: 'Drain and shut off exterior faucets',
        notes: 'Disconnect hoses and drain the lines before the first hard freeze.',
        labels: ['exterior', 'safety'],
        dueOffsetDays: 14,
        subtasks: ['Disconnect hoses', 'Drain the sillcock', 'Store hoses indoors'],
      },
      {
        title: 'Replace furnace filter',
        notes: 'Note the filter size here so next year is easy: ______.',
        labels: ['HVAC'],
        dueOffsetDays: 5,
        subtasks: ['Check filter size', 'Buy a spare'],
      },
      {
        title: 'Test smoke and CO detectors',
        notes: 'Press test on every unit and replace the batteries.',
        labels: ['safety'],
        priority: 'high',
        dueOffsetDays: 1,
        subtasks: ['Smoke detectors', 'Carbon monoxide detectors', 'Replace batteries'],
      },
      {
        title: 'Schedule furnace / heating service',
        notes: 'Book the technician early — fall slots fill up.',
        labels: ['HVAC'],
        dueOffsetDays: -21,
        subtasks: ['Find a licensed tech', 'Confirm the appointment'],
      },
      {
        title: 'Seal drafty doors and windows',
        notes: 'Weatherstripping and caulk around the frames.',
        labels: ['exterior'],
        dueOffsetDays: 21,
        subtasks: ['Check weatherstripping', 'Caulk gaps', 'Add door sweeps'],
      },
      {
        title: 'Winterize the sprinkler / irrigation system',
        notes: 'Blow out the lines if you have them.',
        labels: ['exterior'],
        dueOffsetDays: 14,
        subtasks: ['Shut off the supply', 'Blow out the lines'],
      },
      {
        title: 'Review the emergency kit',
        notes: 'Restock batteries, water and blankets for winter storms.',
        labels: ['safety'],
        dueOffsetDays: 30,
        subtasks: ['Check flashlights', 'Restock water', 'Confirm the weather radio'],
      },
    ],
  }),
  builtin({
    id: 'builtin:spring-home-maintenance',
    title: 'Spring Home Maintenance',
    description:
      'Open the house back up after winter: exterior, roof, HVAC and yard.',
    category: 'Seasonal & Home',
    kind: 'list',
    icon: 'sprout',
    color: 'ok',
    tasks: [
      {
        title: 'Inspect the roof and attic for winter damage',
        notes: 'Look for missing shingles and any new water stains.',
        labels: ['exterior'],
        dueOffsetDays: 7,
        subtasks: ['Check shingles', 'Look for leaks in the attic'],
      },
      {
        title: 'Service the air conditioner',
        notes: 'Replace the filter and clear the condenser of debris.',
        labels: ['HVAC'],
        dueOffsetDays: 14,
        subtasks: ['Replace the filter', 'Clear the condenser', 'Check the drain line'],
      },
      {
        title: 'Turn exterior faucets back on',
        notes: 'Check for leaks at the first connection.',
        labels: ['exterior'],
        dueOffsetDays: 5,
        subtasks: ['Reconnect hoses', 'Check for leaks'],
      },
      {
        title: 'Clean windows and screens',
        labels: ['exterior'],
        dueOffsetDays: 21,
        subtasks: ['Wash windows', 'Rinse screens', 'Repair torn screens'],
      },
      {
        title: 'Check the sump pump and drainage',
        notes: 'Spring rain is the real test.',
        labels: ['safety'],
        priority: 'high',
        dueOffsetDays: 10,
        subtasks: ['Test the pump', 'Clear the discharge line'],
      },
      {
        title: 'Freshen the garden beds',
        labels: ['yard'],
        dueOffsetDays: 28,
        subtasks: ['Pull weeds', 'Add mulch', 'Edge the beds'],
      },
      {
        title: 'Deep-clean the grill and patio furniture',
        labels: ['yard'],
        dueOffsetDays: 30,
        subtasks: ['Scrub the grill grates', 'Wipe down furniture'],
      },
      {
        title: 'Test smoke and CO detectors',
        labels: ['safety'],
        dueOffsetDays: 1,
        subtasks: ['Test each unit', 'Replace batteries'],
      },
    ],
  }),
  builtin({
    id: 'builtin:vehicle-seasonal-prep',
    title: 'Vehicle Seasonal Prep',
    description: 'Get every family vehicle ready for the season change.',
    category: 'Seasonal & Home',
    kind: 'list',
    icon: 'car',
    color: 'ink',
    tasks: [
      {
        title: 'Swap or install seasonal tires',
        notes: 'Book the tire shop early.',
        labels: ['tires'],
        dueOffsetDays: -14,
        subtasks: ['Book the appointment', 'Check tire pressure', 'Confirm tread depth'],
      },
      {
        title: 'Top up washer fluid and check wipers',
        labels: ['fluids'],
        dueOffsetDays: 3,
        subtasks: ['Refill washer fluid', 'Replace worn wipers'],
      },
      {
        title: 'Check the battery',
        labels: ['electrical'],
        dueOffsetDays: 7,
        subtasks: ['Test the charge', 'Clean the terminals'],
      },
      {
        title: 'Pack a seasonal emergency kit',
        notes: 'Blanket, jumper cables, ice scraper as the season requires.',
        labels: ['safety'],
        dueOffsetDays: 10,
        subtasks: ['Blanket', 'Flashlight', 'Scraper and brush'],
      },
      {
        title: 'Check oil, coolant and belts',
        labels: ['fluids'],
        dueOffsetDays: 14,
        subtasks: ['Check oil', 'Check coolant', 'Inspect belts and hoses'],
      },
      {
        title: 'Wash and wax, treat the undercarriage',
        notes: 'Road salt is the enemy — rinse underneath too.',
        labels: ['exterior'],
        dueOffsetDays: 21,
      },
    ],
  }),
  builtin({
    id: 'builtin:family-road-trip-packing',
    title: 'Family Road Trip Packing',
    description:
      'A packing list grouped by label (clothes, kids, car, toiletries) so nothing gets left behind.',
    category: 'Travel & Packing',
    kind: 'list',
    icon: 'plane',
    color: 'accent',
    sortMode: 'label',
    tasks: [
      {
        title: 'Everyone’s clothes',
        labels: ['clothes'],
        subtasks: ['Two outfits per day', 'Pajamas', 'Swimsuits', 'Rain jackets'],
      },
      {
        title: 'Kids’ favorites',
        labels: ['kids'],
        subtasks: ['Stuffed animal', 'Favorite book', 'Travel pillow', 'Snacks'],
      },
      {
        title: 'Toiletry bag',
        labels: ['toiletries'],
        subtasks: ['Toothbrushes', 'Toothpaste', 'Sunscreen', 'Medications'],
      },
      {
        title: 'Car kit',
        labels: ['car'],
        subtasks: ['Phone chargers', 'Paper towels', 'Trash bags', 'First-aid kit'],
      },
      {
        title: 'Snacks and water',
        labels: ['car', 'kids'],
        subtasks: ['Refillable water bottles', 'Fruit', 'Crackers'],
      },
      {
        title: 'Documents',
        notes: 'Keep these in the glovebox.',
        labels: ['car'],
        subtasks: ['Insurance card', 'Registration', 'Park passes'],
      },
      {
        title: 'Electronics',
        labels: ['car'],
        subtasks: ['Tablets', 'Headphones', 'Portable charger'],
      },
      {
        title: 'Pillows and blankets',
        labels: ['clothes'],
        subtasks: ['Travel pillows', 'Throw blankets'],
      },
    ],
  }),
  builtin({
    id: 'builtin:weekly-house-reset',
    title: 'Weekly House Reset',
    description: 'A short shared chore list to bring the house back to calm.',
    category: 'Routines',
    kind: 'list',
    icon: 'sparkles',
    color: 'primary',
    tasks: [
      {
        title: 'Tidy common rooms',
        labels: ['tidy'],
        subtasks: ['Living room', 'Entryway', 'Kitchen counters'],
      },
      {
        title: 'Quick clean bathrooms',
        labels: ['clean'],
        subtasks: ['Wipe sinks', 'Scrub toilets', 'Fresh towels'],
      },
      {
        title: 'Vacuum and sweep',
        labels: ['clean'],
        subtasks: ['Vacuum main floor', 'Sweep kitchen', 'Mop hard floors'],
      },
      {
        title: 'Laundry catch-up',
        labels: ['laundry'],
        subtasks: ['Wash', 'Dry', 'Fold and put away'],
      },
      {
        title: 'Meal plan the week',
        labels: ['kitchen'],
        subtasks: ['Check the fridge', 'Pick five dinners', 'Build the grocery list'],
      },
      {
        title: 'Take out trash and recycling',
        labels: ['tidy'],
      },
      {
        title: 'Water the plants',
        labels: ['tidy'],
      },
    ],
  }),
  builtin({
    id: 'builtin:hosting-guests',
    title: 'Hosting Overnight Guests',
    description: 'Prepare the house and the meals before guests arrive.',
    category: 'Hosting & Events',
    kind: 'list',
    icon: 'utensils',
    color: 'accent',
    tasks: [
      {
        title: 'Confirm arrival details',
        labels: ['planning'],
        dueOffsetDays: -3,
        subtasks: ['Arrival time', 'Dietary needs', 'Parking instructions'],
      },
      {
        title: 'Meal plan and groceries',
        labels: ['kitchen'],
        dueOffsetDays: -2,
        subtasks: ['Breakfasts', 'One dinner', 'Snacks and drinks'],
      },
      {
        title: 'Fresh linens and towels',
        labels: ['clean'],
        dueOffsetDays: -1,
        subtasks: ['Wash sheets', 'Set out towels', 'Extra blanket'],
      },
      {
        title: 'Deep-clean the guest room',
        labels: ['clean'],
        dueOffsetDays: -1,
        subtasks: ['Dust', 'Vacuum', 'Clear a spot for luggage'],
      },
      {
        title: 'Stock the guest bathroom',
        labels: ['clean'],
        dueOffsetDays: -1,
        subtasks: ['Soap and shampoo', 'Toilet paper', 'Phone charger'],
      },
      {
        title: 'Plan an activity',
        labels: ['planning'],
        dueOffsetDays: 0,
      },
      {
        title: 'Set the table and prep the first meal',
        labels: ['kitchen'],
        dueOffsetDays: 0,
        subtasks: ['Set the table', 'Chill the drinks'],
      },
    ],
  }),
  builtin({
    id: 'builtin:holiday-gift-planning',
    title: 'Holiday Gift Planning',
    description: 'Track who, what, and the budget — before the last-minute rush.',
    category: 'Hosting & Events',
    kind: 'list',
    icon: 'gift',
    color: 'accent',
    tasks: [
      {
        title: 'Make the gift list',
        labels: ['planning'],
        subtasks: ['Family', 'Friends', 'Teachers and helpers'],
      },
      {
        title: 'Set the budget',
        labels: ['budget'],
        dueOffsetDays: 7,
      },
      {
        title: 'Shop and order gifts',
        labels: ['shopping'],
        dueOffsetDays: 21,
        subtasks: ['Online orders', 'Local shops', 'Track deliveries'],
      },
      {
        title: 'Wrap and label everything',
        labels: ['shopping'],
        dueOffsetDays: 30,
        subtasks: ['Buy wrapping paper', 'Wrap', 'Add name tags'],
      },
      {
        title: 'Plan the holiday meal',
        labels: ['kitchen'],
        dueOffsetDays: 28,
        subtasks: ['Menu', 'Grocery list', 'Assign dishes'],
      },
      {
        title: 'Mail cards and packages',
        labels: ['planning'],
        dueOffsetDays: 24,
        subtasks: ['Update addresses', 'Postage', 'Ship early'],
      },
    ],
  }),
  builtin({
    id: 'builtin:baby-registry-wishlist',
    title: 'Baby Registry & Wishlist',
    description:
      'A shareable registry: add the things you need, then turn on a public link so friends and family can claim items. Uses Cost, Store, and Product Link fields so guests can see a price and buy the right thing.',
    category: 'Hosting & Events',
    kind: 'list',
    icon: 'gift',
    color: 'accent',
    customFields: [
      { key: 'cost', name: 'Cost', fieldType: 'currency' },
      { key: 'store', name: 'Store', fieldType: 'text' },
      { key: 'product_link', name: 'Product Link', fieldType: 'url' },
    ],
    tasks: [
      {
        title: 'Convertible car seat',
        notes: 'Rear-facing to booster. Any safe, well-reviewed model is perfect — see the link for the one we picked.',
        labels: ['gear', 'must-have'],
        priority: 'high',
        customFields: { cost: 249, store: 'Online', product_link: 'https://example.com/registry/car-seat' },
        subtasks: ['Check the safety rating', 'Confirm the return window'],
      },
      {
        title: 'Pack of muslin swaddles',
        notes: 'You can never have too many. Any neutral colors are lovely.',
        labels: ['clothes'],
        customFields: { cost: 24, store: 'Local', product_link: 'https://example.com/registry/swaddles' },
      },
      {
        title: 'Sound machine',
        notes: 'For naps and nighttime. A plug-in one is fine.',
        labels: ['nursery'],
        customFields: { cost: 39, store: 'Online', product_link: 'https://example.com/registry/sound-machine' },
      },
      {
        title: 'Diaper pail + refills',
        notes: 'The kind that actually keeps the smell in. Refill packs welcome.',
        labels: ['must-have'],
        customFields: { cost: 55, store: 'Local' },
      },
      {
        title: 'Board books bundle',
        notes: 'Sturdy little books for tiny hands — anything with animals or trucks.',
        labels: ['books'],
        customFields: { cost: 30, store: 'Local' },
      },
      {
        title: 'Nursing / feeding pillow',
        notes: 'A supportive one with a washable cover.',
        labels: ['feeding'],
        customFields: { cost: 45, store: 'Online', product_link: 'https://example.com/registry/feeding-pillow' },
      },
    ],
  }),
  builtin({
    id: 'builtin:emergency-kit-audit',
    title: 'Emergency Kit Audit',
    description: 'Check and refresh the household emergency supplies.',
    category: 'Seasonal & Home',
    kind: 'list',
    icon: 'heart-pulse',
    color: 'danger',
    tasks: [
      {
        title: 'Check water and food supplies',
        notes: 'One gallon of water per person per day, for at least three days.',
        labels: ['supplies'],
        priority: 'high',
        subtasks: ['Water', 'Non-perishable food', 'Manual can opener'],
      },
      {
        title: 'Test flashlights and the weather radio',
        notes: 'Replace dead batteries.',
        labels: ['power'],
        subtasks: ['Flashlights', 'Weather radio', 'Spare batteries'],
      },
      {
        title: 'Review the first-aid kit',
        notes: 'Replace anything expired.',
        labels: ['medical'],
        subtasks: ['Bandages', 'Medications', 'Antiseptic'],
      },
      {
        title: 'Check important documents',
        notes: 'Keep copies in a waterproof bag or a safe.',
        labels: ['documents'],
        subtasks: ['IDs', 'Insurance', 'Emergency contacts'],
      },
      {
        title: 'Confirm the family meeting plan',
        notes: 'Where to meet and who to call.',
        labels: ['planning'],
        subtasks: ['Meeting spot', 'Out-of-town contact'],
      },
      {
        title: 'Restock seasonal items',
        labels: ['supplies'],
        subtasks: ['Blankets', 'Hand warmers', 'Ice melt'],
      },
    ],
  }),
  builtin({
    id: 'builtin:moving-relocation-board',
    title: 'Moving & Relocation',
    description: 'A board to run a move from planning through moving week.',
    category: 'Household Projects',
    kind: 'project',
    icon: 'home',
    color: 'primary',
    defaultView: 'board',
    columns: columns('Planning', 'Packing', 'Moving Week', 'Done'),
    tasks: [
      {
        title: 'Set the moving budget',
        labels: ['money'],
        columnIndex: 0,
        subtasks: ['Truck or movers', 'Deposits', 'Supplies'],
      },
      {
        title: 'Research and book movers',
        labels: ['planning'],
        columnIndex: 0,
        dueOffsetDays: -30,
        subtasks: ['Get three quotes', 'Check reviews', 'Confirm the date'],
      },
      {
        title: 'Declutter room by room',
        labels: ['packing'],
        columnIndex: 1,
        subtasks: ['Donate pile', 'Sell pile', 'Trash pile'],
      },
      {
        title: 'Pack and label boxes',
        labels: ['packing'],
        columnIndex: 1,
        subtasks: ['Label by room', 'Keep an essentials box'],
      },
      {
        title: 'Transfer utilities and mail',
        labels: ['paperwork'],
        columnIndex: 2,
        dueOffsetDays: -7,
        subtasks: ['Electricity', 'Water', 'Internet', 'Mail forwarding'],
      },
      {
        title: 'Change of address',
        labels: ['paperwork'],
        columnIndex: 2,
        subtasks: ['Post office', 'Banks', 'Subscriptions'],
      },
      {
        title: 'Clean the old place',
        labels: ['moving'],
        columnIndex: 2,
        dueOffsetDays: 0,
        subtasks: ['Final walkthrough', 'Patch nail holes'],
      },
      {
        title: 'Unpack the essentials first',
        labels: ['moving'],
        columnIndex: 3,
        subtasks: ['Beds', 'Kitchen basics', 'Toiletries'],
      },
    ],
  }),
  builtin({
    id: 'builtin:garden-season-plan',
    title: 'Garden Season Plan',
    description: 'From ideas to harvest: plan, source, plant, and maintain.',
    category: 'Seasonal & Home',
    kind: 'project',
    icon: 'sprout',
    color: 'ok',
    defaultView: 'board',
    columns: columns('Ideas', 'Seeds & Supplies', 'Planting', 'Done'),
    tasks: [
      {
        title: 'Sketch the garden layout',
        labels: ['planning'],
        columnIndex: 0,
        subtasks: ['Measure the beds', 'Note sun and shade'],
      },
      {
        title: 'Pick this year’s vegetables',
        labels: ['planning'],
        columnIndex: 0,
        subtasks: ['Tomatoes', 'Peppers', 'Herbs'],
      },
      {
        title: 'Order seeds and starts',
        labels: ['supplies'],
        columnIndex: 1,
        dueOffsetDays: -14,
        subtasks: ['Seeds', 'Seedlings', 'Soil and compost'],
      },
      {
        title: 'Build or refresh the beds',
        labels: ['supplies'],
        columnIndex: 1,
        subtasks: ['Turn the soil', 'Add compost'],
      },
      {
        title: 'Plant and label everything',
        labels: ['planting'],
        columnIndex: 2,
        dueOffsetDays: 7,
        subtasks: ['Harden off seedlings', 'Water in'],
      },
      {
        title: 'Set up watering and mulch',
        labels: ['planting'],
        columnIndex: 2,
        subtasks: ['Lay drip lines', 'Mulch the beds'],
      },
    ],
  }),
  builtin({
    id: 'builtin:gift-shopping-board',
    title: 'Gift Research & Shopping Board',
    description:
      'Research gift ideas per person, accept or reject them with notes, and track a running spend. Uses for:/store: labels and a numeric cost so the board rolls up by recipient.',
    category: 'Hosting & Events',
    kind: 'project',
    icon: 'gift',
    color: 'accent',
    defaultView: 'board',
    sortMode: 'label',
    customFields: [{ key: 'cost', name: 'Cost', fieldType: 'currency' }],
    columns: [
      { title: 'Proposed', position: 0, role: 'default' },
      { title: 'Accepted', position: 1, role: 'default' },
      { title: 'Purchased', position: 2, role: 'done' },
      { title: 'Rejected', position: 3, role: 'rejected' },
    ],
    tasks: [
      {
        title: 'Cozy reading lamp',
        notes:
          'Warm, dimmable light for late reading. Comes in oak or walnut — she likes walnut. Reviews praise the build quality.',
        labels: ['for:Mom', 'store:Local'],
        customFields: { cost: 65 },
        columnIndex: 0,
        subtasks: ['Check the shade color', 'Compare two finishes'],
      },
      {
        title: 'Trail running vest',
        notes:
          '10L vest with soft flasks for weekend runs. He is between a medium and a large — order both and return one.',
        labels: ['for:Alex', 'store:Amazon'],
        customFields: { cost: 120 },
        columnIndex: 1,
        subtasks: ['Confirm the size chart', 'Check the return window'],
      },
      {
        title: 'Family board-game night set',
        notes:
          'A cooperative game the whole family can play in under an hour. See the rulebook: https://example.com/games/coop-kit',
        labels: ['for:Family', 'store:Local'],
        customFields: { cost: 45 },
        columnIndex: 0,
      },
      {
        title: 'Espresso bean subscription',
        notes: 'A three-month bag subscription. She already owns a grinder, so beans only.',
        labels: ['for:Grandma', 'store:Online'],
        customFields: { cost: 54 },
        columnIndex: 0,
      },
    ],
  }),
];

/** Look up a built-in gallery template by its stable `builtin:<slug>` id. */
export function findBuiltinTemplate(id: string): TemplateRecord | undefined {
  return BUILTIN_TEMPLATES.find((template) => template.id === id);
}
