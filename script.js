// --- FIREBASE INITIALIZATION ---
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-app-id';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : null;
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;
let db, auth, userId = null;
let inventory = []; // Global inventory now managed by Firestore snapshot

// Global element references
const loadingSpinner = document.getElementById('loading-spinner');
const userIdDisplay = document.getElementById('user-id-display');
const inventoryGrid = document.getElementById('inventory-grid');
const inventoryTray = document.getElementById('inventory-tray');
const caseContainer = document.getElementById('case-container');
const emptyState = document.getElementById('empty-state');
const filterBtns = document.querySelectorAll('.filter-btn');

// Firestore collection path
function getCollectionRef() {
        return collection(db, `artifacts/${appId}/public/data/pens`);
}

async function initializeFirebase() {
    if (!firebaseConfig) {
        console.error("Firebase config is missing.");
        userIdDisplay.innerText = "Config Error";
        loadingSpinner.classList.add('hidden');
        return;
    }
    try {
        // Set Firestore logging level (useful for debugging)
        setLogLevel('error'); // Set to 'debug' for detailed logging

        const app = initializeApp(firebaseConfig);
        db = getFirestore(app);
        auth = getAuth(app);

        userIdDisplay.innerText = "Authenticating...";

        // Sign in with custom token or anonymously
        if (initialAuthToken) {
            await signInWithCustomToken(auth, initialAuthToken);
        } else {
            await signInAnonymously(auth);
        }

        // Wait for auth state to resolve and set user ID
        onAuthStateChanged(auth, (user) => {
            if (user) {
                userId = user.uid;
                userIdDisplay.innerText = userId;
                startRealtimeListener();
            } else {
                // This case should be rare in Canvas but handles anonymous sign-out
                console.error("Authentication failed or signed out.");
                userIdDisplay.innerText = "Auth Failed";
                loadingSpinner.classList.add('hidden');
            }
        });

    } catch (error) {
        console.error("Firebase initialization failed:", error);
        userIdDisplay.innerText = "Init Error";
        loadingSpinner.classList.add('hidden');
    }
}

/**
 * Helper function to extract a numerical code from the pen name for sorting.
 * Returns a number or Infinity if none is found.
 */
function extractNumber(name) {
    // Tries to find numbers, often associated with Stabilo or Zig codes (e.g., (46), 020)
    const match = name.match(/(\d+)/);
    if (match) {
        return parseInt(match[1], 10);
    }
    // Use Infinity for alphabetical items to place them after numbered items.
    return Infinity;
}

// Real-time listener using onSnapshot
function startRealtimeListener() {
    const pensQuery = query(getCollectionRef());

    onSnapshot(pensQuery, (snapshot) => {
        inventory = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        // --- CUSTOM SORTING LOGIC ---
        inventory.sort((a, b) => {
            const numA = extractNumber(a.name);
            const numB = extractNumber(b.name);

            // 1. Sort by number first
            if (numA !== Infinity || numB !== Infinity) {
                if (numA !== numB) {
                    return numA - numB;
                }
            }

            // 2. If numbers are the same (or both are Infinity), sort alphabetically
            return a.name.localeCompare(b.name);
        });
        // --- END CUSTOM SORTING LOGIC ---

        // Process initial render and hide loading screen
        render();
        updateStats();
        loadingSpinner.classList.add('hidden');
    }, (error) => {
        console.error("Firestore snapshot listener failed:", error);
        window.alert("Database connection lost. Please refresh.");
        loadingSpinner.classList.add('hidden');
    });
}

// --- DATA MANIPULATION (Firestore Operations) ---

async function saveData(item) {
    if (!userId) return;

    try {
        // Determine if we are updating an existing item or adding a new one
        const penId = item.id;
        const penRef = doc(db, `artifacts/${appId}/public/data/pens`, penId.toString());

        await setDoc(penRef, item, { merge: true });

    } catch (error) {
        console.error("Error saving data:", error);
        window.alert(`Could not save pen: ${item.name}. Check console for details.`);
    }
}

async function updatePenQty(id, d) {
    if (!userId) return;
    const item = inventory.find(x => x.id == id);
    if (!item) return;

    const newQty = item.qty + d;
    const penRef = doc(db, `artifacts/${appId}/public/data/pens`, id.toString());

    if (newQty <= 0) {
            // Use custom modal replacement instead of alert/confirm
        const confirmed = window.confirm(`Remove ${item.name} from your pond?`);
        if (confirmed) {
            await deleteDoc(penRef);
        } else {
            // If user cancels removal, keep quantity at 1
            await updateDoc(penRef, { qty: 1 });
        }
    } else {
        await updateDoc(penRef, { qty: newQty });
    }
}

async function clearAllData() {
    if (!userId) return;
    if (window.confirm("Are you sure you want to drain the entire pond? This will delete ALL pens for everyone.")) {
        try {
            const batch = writeBatch(db);
            const pensQuery = query(getCollectionRef());
            const snapshot = await getDocs(pensQuery);

            snapshot.docs.forEach((doc) => {
                batch.delete(doc.ref);
            });

            await batch.commit();
            window.alert("Pond drained successfully!");
        } catch (error) {
            console.error("Error clearing data:", error);
            window.alert("Error draining the pond.");
        }
    }
}

async function updatePenPosition(id, x, y) {
    if (!userId) return;
    try {
            const penRef = doc(db, `artifacts/${appId}/public/data/pens`, id.toString());
            await updateDoc(penRef, { x: x, y: y });
    } catch (error) {
            console.error("Error updating position:", error);
    }
}


// --- APPLICATION LOGIC (Mostly Unchanged) ---

let viewMode = 'grid';
let currentFilter = 'all';
let currentSearch = '';
let foundScanItems = [];
let draggedItem = null;
let activeTouchId = null;
let dragOffset = { x: 0, y: 0 };

document.addEventListener('DOMContentLoaded', () => {
    if(localStorage.getItem('theme') === 'dark') document.documentElement.classList.add('dark');
    initializeFirebase();
    updateCatalogList();
    filterView('all');
});

const PEN_CATALOG = {
    Sharpie: [
        { id: 'SG-BLK', name: 'Black', hex: '#000000', type: 'Plastic' },
        { id: 'SG-BLU', name: 'Blue', hex: '#0000FF', type: 'Plastic' },
        { id: 'SG-RED', name: 'Red', hex: '#FF0000', type: 'Plastic' },
        { id: 'SG-PUR', name: 'Purple', hex: '#800080', type: 'Plastic' },
        { id: 'SG-GRN', name: 'Green', hex: '#008000', type: 'Plastic' },
        { id: 'SG-TEA', name: 'Teal', hex: '#008080', type: 'Plastic' },
        { id: 'SG-PNK', name: 'Pink', hex: '#FFC0CB', type: 'Plastic' },
        { id: 'SG-ORG', name: 'Orange', hex: '#FFA500', type: 'Plastic' },
        { id: 'SG-LME', name: 'Lime', hex: '#32CD32', type: 'Plastic' },
        { id: 'SG-RAS', name: 'Raspberry', hex: '#E30B5D', type: 'Plastic' },
        { id: 'SG-SLT', name: 'Slate Blue', hex: '#6A5ACD', type: 'Plastic' },
        { id: 'SG-RUB', name: 'Ruby', hex: '#E0115F', type: 'Plastic' },
        { id: 'SG-GAR', name: 'Garnet', hex: '#733635', type: 'Plastic' },
        { id: 'SG-PLM', name: 'Plum', hex: '#DDA0DD', type: 'Plastic' },
        { id: 'SG-COCO', name: 'Cocoa', hex: '#D2691E', type: 'Plastic' },
        { id: 'SGM-GM-BK', name: 'Gunmetal (Black Ink)', hex: '#444444', type: 'Metal', finish: 'metal-gunmetal' },
        { id: 'SGM-GM-BL', name: 'Gunmetal (Blue Ink)', hex: '#0000FF', type: 'Metal', finish: 'metal-gunmetal' },
        { id: 'SGM-CH-BK', name: 'Champagne (Black Ink)', hex: '#F7E7CE', type: 'Metal', finish: 'metal-champagne' },
        { id: 'SGM-MB-BK', name: 'Matte Black (Black Ink)', hex: '#1a1a1a', type: 'Metal', finish: 'metal-matte' },
        { id: 'SGM-RG-BK', name: 'Rose Gold (Black Ink)', hex: '#B76E79', type: 'Metal', finish: 'metal-rosegold' },
        { id: 'SGM-MN-BK', name: 'Midnight Blue (Black Ink)', hex: '#191970', type: 'Metal', finish: 'metal-midnight' },
        { id: 'SGM-MN-BL', name: 'Midnight Blue (Blue Ink)', hex: '#000080', type: 'Metal', finish: 'metal-midnight' },
        { id: 'SGM-CR-BK', name: 'Chrome (Black Ink)', hex: '#C0C0C0', type: 'Metal', finish: 'metal-chrome' },
        { id: 'SGM-WP-BK', name: 'White Pearl (Black Ink)', hex: '#F5F5F5', type: 'Metal', finish: 'bg-white' }
    ],
    Stabilo: [
        { id: '88/46', name: 'Black (46)', hex: '#000000' }, { id: '88/41', name: 'Blue (41)', hex: '#0000FF' }, { id: '88/40', name: 'Red (40)', hex: '#FF0000' }, { id: '88/36', name: 'Green (36)', hex: '#008000' }, { id: '88/55', name: 'Violet (55)', hex: '#8B00FF' }, { id: '88/56', name: 'Pink (56)', hex: '#FFC0CB' }, { id: '88/58', name: 'Lilac (58)', hex: '#C8A2C8' }, { id: '88/54', name: 'Orange (54)', hex: '#FFA500' }, { id: '88/44', name: 'Yellow (44)', hex: '#FFFF00' }, { id: '88/45', name: 'Brown (45)', hex: '#A52A2A' }, { id: '88/96', name: 'Dark Grey (96)', hex: '#444444' }, { id: '88/94', name: 'Light Grey (94)', hex: '#A9A9A9' }, { id: '88/22', name: 'Night Blue (22)', hex: '#191970' }, { id: '88/32', name: 'Ultramarine (32)', hex: '#120A8F' }, { id: '88/57', name: 'Azure (57)', hex: '#007FFF' }, { id: '88/51', name: 'Turquoise Blue (51)', hex: '#00CED1' }, { id: '88/53', name: 'Turquoise Green (53)', hex: '#40E0D0' }, { id: '88/13', name: 'Ice Green (13)', hex: '#98FF98' }, { id: '88/33', name: 'Light Green (33)', hex: '#90EE90' }, { id: '88/63', name: 'Earth Green (63)', hex: '#556B2F' }, { id: '88/43', name: 'Leaf Green (43)', hex: '#228B22' }, { id: '88/89', name: 'Dark Ochre (89)', hex: '#B8860B' }, { id: '88/26', name: 'Apricot (26)', hex: '#FBCEB1' }, { id: '88/50', name: 'Crimson (50)', hex: '#DC143C' }, { id: '88/48', name: 'Carmine (48)', hex: '#960018' }, { id: '88/11', name: 'Ice Blue (11)', hex: '#E0FFFF' }, { id: '88/16', name: 'Light Emerald (16)', hex: '#50C878' }, { id: '88/24', name: 'Lemon Yellow (24)', hex: '#FFF44F' }, { id: '88/29', name: 'Light Pink (29)', hex: '#FFB6C1' }, { id: '88/30', name: 'Pale Vermillion (30)', hex: '#E34234' }, { id: '88/31', name: 'Light Blue (31)', hex: '#ADD8E6' }, { id: '88/59', name: 'Light Lilac (59)', hex: '#DCD0FF' }, { id: '88/65', name: 'Umber (65)', hex: '#635147' }, { id: '88/88', name: 'Light Ochre (88)', hex: '#E3A857' }, { id: '88/95', name: 'Cold Grey (95)', hex: '#808080' }, { id: '88/97', name: 'Deep Cold Grey (97)', hex: '#696969' }, { id: '88/98', name: 'Payne\'s Grey (98)', hex: '#536878' }, { id: '88/38', name: 'Sanguine (38)', hex: '#BC3F4A' }, { id: '88/75', name: 'Sienna (75)', hex: '#A0522D' }, { id: '88/92', name: 'Ruby Red (92)', hex: '#E0115F' }, { id: '88/19', name: 'Purple (19)', hex: '#800080' }, { id: '88/49', name: 'Strawberry Red (49)', hex: '#C83F49' }, { id: '88/79', name: 'Rust Red (79)', hex: '#DA2C43' }, { id: '88/34', name: 'Pistachio (34)', hex: '#93C572' }, { id: '88/60', name: 'Plum (60)', hex: '#DDA0DD' }, { id: '88/28', name: 'Blush (28)', hex: '#DE5D83' }, { id: '88/62', name: 'Grey Violet (62)', hex: '#8a7f8d' }, { id: '88/17', name: 'Heliotrope (17)', hex: '#DF73FF' }, { id: '88/23', name: 'Light Grey (23)', hex: '#D3D3D3' }, { id: '88/35', name: 'Moss Green (35)', hex: '#8A9A5B' }, { id: '88/99', name: 'Olive Green (99)', hex: '#808000' }, { id: '88/39', name: 'Yellow Ochre (39)', hex: '#C59132' }, { id: '88/12', name: 'Eucalyptus (12)', hex: '#44D7A8' }, { id: '88/66', name: 'Khaki (66)', hex: '#B5651D' }, { id: '88/70', name: 'Apple Green (70)', hex: '#8DB600' }, { id: '88/93', name: 'Warm Grey (93)', hex: '#C5C6C7' }, { id: '88/37', name: 'Mud Green (37)', hex: '#5C5C2C' }, { id: '88/47', name: 'Rust Red (47)', hex: '#993333' }, { id: '88/25', name: 'Light Orange (25)', hex: '#FFAC30' }, { id: '88/85', name: 'Papaya (85)', hex: '#FF7F49' }, { id: '88/86', name: 'Beige (86)', hex: '#E3C69D' }, { id: '88/87', name: 'Curry (87)', hex: '#C88A2C' }, { id: '88/67', name: 'Mustard (67)', hex: '#E3B778' }, { id: '88/14', name: 'Lime Green (14)', hex: '#8FCB5D' }, { id: '88/144', name: 'Milky Yellow (144)', hex: '#F3E5AB' }, { id: '88/126', name: 'Creamy Peach (126)', hex: '#FFCC99' }, { id: '88/129', name: 'Pink Blush (129)', hex: '#FFD1DC' }, { id: '88/158', name: 'Lilac Haze (158)', hex: '#E6E6FA' }, { id: '88/116', name: 'Hint of Mint (116)', hex: '#98FF98' }, { id: '88/113', name: 'Touch of Turquoise (113)', hex: '#AFEEEE' }, { id: '88/111', name: 'Cloudy Blue (111)', hex: '#B0E0E6' }, { id: '88/133', name: 'Lime Green (133)', hex: '#D1FFBD' }, { id: '88/140', name: 'Coral Red (140)', hex: '#FF7F50' }, { id: '88/150', name: 'Cherry Blossom (150)', hex: '#FFB7C5' }, { id: '88/194', name: 'Misty Grey (194)', hex: '#C0C0C0' }, { id: '88/024', name: 'Neon Yellow (024)', hex: '#CCFF00' }, { id: '88/033', name: 'Neon Green (033)', hex: '#39FF14' }, { id: '88/040', name: 'Neon Red (040)', hex: '#FF3131' }, { id: '88/054', name: 'Neon Orange (054)', hex: '#FF5F1F' }, { id: '88/056', name: 'Neon Pink (056)', hex: '#FF44CC' }, { id: '88/041', name: 'Neon Blue (041)', hex: '#1F51FF' }
    ],
    LePen: [
        { id: 'LP-BLK', name: 'Black', hex: '#000000', type: 'Standard' }, { id: 'LP-RED', name: 'Red', hex: '#FF0000', type: 'Standard' }, { id: 'LP-BLU', name: 'Blue', hex: '#0000FF', type: 'Standard' }, { id: 'LP-GRN', name: 'Green', hex: '#008000', type: 'Standard' }, { id: 'LP-BRN', name: 'Brown', hex: '#8B4513', type: 'Standard' }, { id: 'LP-LAV', name: 'Lavender', hex: '#E6E6FA', type: 'Standard' }, { id: 'LP-OLV', name: 'Olive Green', hex: '#808080', type: 'Standard' }, { id: 'LP-DGR', name: 'Dark Grey', hex: '#A9A9A9', type: 'Standard' }, { id: 'LP-BUR', name: 'Burgundy', hex: '#800020', type: 'Standard' }, { id: 'LP-OBL', name: 'Oriental Blue', hex: '#007FFF', type: 'Standard' }, { id: 'LP-ORC', name: 'Orchid', hex: '#DA70D6', type: 'Standard' }, { id: 'LP-TEA', name: 'Teal', hex: '#008080', type: 'Standard' }, { id: 'LP-AME', name: 'Amethyst', hex: '#9966CC', type: 'Standard' }, { id: 'LP-MAG', name: 'Magenta', hex: '#FF00FF', type: 'Standard' }, { id: 'LP-PER', name: 'Periwinkle', hex: '#CCCCFF', type: 'Standard' }, { id: 'LP-PBL', name: 'Pale Blue', hex: '#AFEEEE', type: 'Pastel' }, { id: 'LP-WIS', name: 'Wisteria', hex: '#C9A0DC', type: 'Pastel' }, { id: 'LP-PEP', name: 'Peppermint', hex: '#98FF98', type: 'Pastel' }, { id: 'LP-PCH', name: 'Pastel Peach', hex: '#FFDAB9', type: 'Pastel' }, { id: 'LP-CPK', name: 'Coral Pink', hex: '#F88379', type: 'Pastel' }, { id: 'LP-YEL', name: 'Yellow', hex: '#FFFF00', type: 'Pastel' }, { id: 'LP-NBL', name: 'Fluorescent Blue', hex: '#1F51FF', type: 'Neon' }, { id: 'LP-NGR', name: 'Fluorescent Green', hex: '#39FF14', type: 'Neon' }, { id: 'LP-NYE', name: 'Fluorescent Yellow', hex: '#CCFF00', type: 'Neon' }, { id: 'LP-NOR', name: 'Fluorescent Orange', hex: '#FF5F1F', type: 'Neon' }, { id: 'LP-NPK', name: 'Fluorescent Pink', hex: '#FF44CC', type: 'Neon' }, { id: 'LP-NVI', name: 'Fluorescent Violet', hex: '#8B00FF', type: 'Neon' }, { id: 'LP-SEP', name: 'Sepia', hex: '#704214', type: 'Retro' }, { id: 'LP-PMV', name: 'Pale Mauve', hex: '#996666', type: 'Retro' }, { id: 'LP-MUS', name: 'Mustard', hex: '#FFDB58', type: 'Retro' }, { id: 'LP-JAD', name: 'Jade Green', hex: '#00A86B', type: 'Retro' }, { id: 'LP-SLT', name: 'Slate Grey', hex: '#708090', type: 'Retro' }, { id: 'LP-CHE', name: 'Cherry', hex: '#DE3163', type: 'Retro' }
    ],
    Zig: [
        { id: '010', name: 'Black (010)', hex: '#000000' }, { id: '020', name: 'Red (020)', hex: '#FF0000' }, { id: '030', name: 'Blue (030)', hex: '#0000FF' }, { id: '040', name: 'Green (040)', hex: '#008000' }, { id: '050', name: 'Yellow (050)', hex: '#FFFF00' }, { id: '060', name: 'Brown (060)', hex: '#8B4513' }, { id: '070', name: 'Orange (070)', hex: '#FFA500' }, { id: '080', name: 'Violet (080)', hex: '#EE82EE' }, { id: '022', name: 'Carmine Red (022)', hex: '#FF0038' }, { id: '025', name: 'Pink (025)', hex: '#FFC0CB' }, { id: '026', name: 'Light Pink (026)', hex: '#FFB6C1' }, { id: '031', name: 'Cobalt Blue (031)', hex: '#0047AB' }, { id: '032', name: 'Persian Blue (032)', hex: '#1C39BB' }, { id: '035', name: 'Deep Blue (035)', hex: '#00008B' }, { id: '041', name: 'Light Green (041)', hex: '#90EE90' }, { id: '043', name: 'Olive Green (043)', hex: '#808000' }, { id: '044', name: 'Deep Green (044)', hex: '#006400' }, { id: '052', name: 'Bright Yellow (052)', hex: '#FFD700' }, { id: '061', name: 'Light Brown (061)', hex: '#A52A2A' }, { id: '062', name: 'Dark Brown (062)', hex: '#654321' }, { id: '071', name: 'Flesh Colour (071)', hex: '#FFDAB9' }, { id: '072', name: 'Beige (072)', hex: '#F5F5DC' }, { id: '081', name: 'Light Violet (081)', hex: '#D8BFD8' }, { id: '090', name: 'Gray (090)', hex: '#808080' }, { id: '091', name: 'Light Gray (091)', hex: '#D3D3D3' }, { id: '092', name: 'Blue Gray (092)', hex: '#6699CC' }
    ]
};

function updateCatalogList() {
    const brand = document.querySelector('input[name="brand"]:checked').value;
    const select = document.getElementById('catalog-select');
    const items = PEN_CATALOG[brand] || [];
    select.innerHTML = '<option value="">-- Pick a Color --</option>';
    if (brand === 'Sharpie') {
        const plastics = items.filter(i => i.type === 'Plastic').sort((a,b) => a.name.localeCompare(b.name));
        const metals = items.filter(i => i.type === 'Metal').sort((a,b) => a.name.localeCompare(b.name));
        if(plastics.length) { const grp = document.createElement('optgroup'); grp.label = "Plastic Barrels"; plastics.forEach(i => appendOpt(grp, i)); select.appendChild(grp); }
        if(metals.length) { const grp = document.createElement('optgroup'); grp.label = "Metal Barrels"; metals.forEach(i => appendOpt(grp, i)); select.appendChild(grp); }
    } else if (brand === 'LePen') {
        ['Standard', 'Pastel', 'Neon', 'Retro'].forEach(type => {
            const groupItems = items.filter(i => i.type === type).sort((a,b) => a.name.localeCompare(b.name));
            if(groupItems.length) { const grp = document.createElement('optgroup'); grp.label = `${type} Collection`; groupItems.forEach(i => appendOpt(grp, i)); select.appendChild(grp); }
        });
    } else {
        items.sort((a, b) => {
            const nA = (a.id.match(/\/(\d+)$/)||[])[1]; const nB = (b.id.match(/\/(\d+)$/)||[])[1];
            return (nA && nB) ? nA - nB : a.name.localeCompare(b.name);
        });
        items.forEach(i => appendOpt(select, i));
    }
}
function appendOpt(parent, item) { const opt = document.createElement('option'); opt.value = JSON.stringify(item); opt.textContent = item.name; parent.appendChild(opt); }
function fillFromCatalog() { const val = document.getElementById('catalog-select').value; if(!val) return; const item = JSON.parse(val); document.getElementById('name-input').value = item.name; document.getElementById('color-input').value = item.hex; }
function toggleModal(id) {
    const m = document.getElementById(id); const c = m.querySelector('.modal-container');
    m.classList.toggle('opacity-0'); m.classList.toggle('pointer-events-none'); document.body.classList.toggle('modal-active');
    if(!m.classList.contains('opacity-0')) { document.getElementById('add-form').reset(); document.getElementById('qty-input').value = 1; cancelScan(); updateCatalogList(); c.classList.remove('scale-95'); c.classList.add('scale-100'); } else { c.classList.remove('scale-100'); c.classList.add('scale-95'); }
}
function setView(mode) {
    viewMode = mode;
    document.getElementById('btn-grid').classList.toggle('active', mode === 'grid');
    document.getElementById('btn-tray').classList.toggle('active', mode === 'tray');
    document.getElementById('btn-case').classList.toggle('active', mode === 'case');

    inventoryGrid.classList.add('hidden');
    inventoryTray.classList.add('hidden');
    document.getElementById('inventory-case').classList.add('hidden');

    if (mode === 'grid') inventoryGrid.classList.remove('hidden');
    else if (mode === 'tray') inventoryTray.classList.remove('hidden');
    else if (mode === 'case') document.getElementById('inventory-case').classList.remove('hidden');

    render();
}
function toggleDarkMode() { document.documentElement.classList.toggle('dark'); localStorage.setItem('theme', document.documentElement.classList.contains('dark') ? 'dark' : 'light'); }
function handleSearch(val) { currentSearch = val.toLowerCase(); render(); }
function filterView(brand) {
    currentFilter = brand;
    filterBtns.forEach(btn => {
        const isBtnForBrand = btn.id === `filter-${brand.toLowerCase()}`;
        if (isBtnForBrand) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
    render();
}

function render() {
    let container;
    if (viewMode === 'grid') container = inventoryGrid;
    else if (viewMode === 'tray') container = inventoryTray;
    else if (viewMode === 'case') container = caseContainer;

    if (!container) return; // Guard against null container
    container.innerHTML = '';

    const filtered = inventory.filter(i => {
        const brandMatch = currentFilter === 'all' || i.brand === currentFilter;
        const searchMatch = i.name.toLowerCase().includes(currentSearch);
        return brandMatch && searchMatch;
    });

    if(filtered.length === 0) { emptyState.classList.remove('hidden'); return; }
    emptyState.classList.add('hidden');

    filtered.forEach(item => {
        if (viewMode === 'grid') container.appendChild(createGridCard(item));
        else if (viewMode === 'tray') container.appendChild(createTrayItem(item));
        else if (viewMode === 'case') container.appendChild(createCaseItem(item));
    });
}

function createGridCard(item) {
    const div = document.createElement('div');
    const isSharpie = item.brand === 'Sharpie'; const isMetal = item.name.includes('Barrel'); const isLePen = item.brand === 'LePen'; const isZig = item.brand === 'Zig';
    let finishClass = 'bg-gray-900'; let textColor = 'text-white';
    if(isSharpie && isMetal) {
        const catalogItem = PEN_CATALOG.Sharpie.find(p => p.name === item.name);
        finishClass = catalogItem ? `${catalogItem.finish} metal-finish` : 'bg-gray-400';
        textColor = 'text-gray-900';
        if(finishClass.includes('matte') || finishClass.includes('midnight') || finishClass.includes('gunmetal')) textColor = 'text-white';
    }
    if(isSharpie) {
        div.innerHTML = `<div class="bg-white dark:bg-pond-dark rounded-2xl shadow-sm border-2 border-duck-pale dark:border-pond-light overflow-hidden group hover:shadow-md transition-all hover:-translate-y-1"><div class="h-10 w-full flex items-center justify-between px-3 ${finishClass}"><span class="text-[10px] font-black uppercase tracking-widest ${textColor}">S-Gel</span><div class="w-5 h-5 rounded-full border-2 border-white/50 shadow-sm" style="background-color: ${item.color}"></div></div><div class="p-4"><div class="flex justify-between items-start mb-2"><div><h4 class="font-bold text-gray-800 dark:text-white text-sm leading-tight">${item.name}</h4><span class="text-[10px] font-bold text-gray-400 dark:text-duck-water uppercase">${isMetal ? 'Metal' : 'Plastic'} Series</span></div><div class="bg-duck-pale dark:bg-pond-deep dark:text-duck-yellow rounded-lg px-2 py-1 text-xs font-bold">x${item.qty}</div></div><div class="flex justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity"><button onclick="updatePenQty('${item.id}', 1)" class="text-duck-water hover:text-blue-600 dark:hover:text-duck-yellow"><i class="fas fa-plus-circle text-lg"></i></button><button onclick="updatePenQty('${item.id}', -1)" class="text-gray-400 hover:text-red-500"><i class="fas fa-minus-circle text-lg"></i></button></div></div></div>`;
    } else if (isLePen) {
        div.innerHTML = `<div class="bg-white dark:bg-pond-dark rounded-2xl shadow-sm border-2 border-duck-pale dark:border-pond-light overflow-hidden group hover:shadow-md transition-all hover:-translate-y-1"><div class="p-4"><div class="flex justify-center mb-3"><div class="lepen-barrel w-full" style="background-color: ${item.color}"></div></div><div class="flex justify-between items-start mb-2"><div><h4 class="font-bold text-gray-800 dark:text-white text-sm leading-tight">${item.name}</h4><span class="text-[10px] font-bold text-lepen-600 dark:text-lepen-500 uppercase tracking-widest">Le Pen 0.3</span></div><div class="bg-duck-pale dark:bg-pond-deep dark:text-duck-yellow rounded-lg px-2 py-1 text-xs font-bold">x${item.qty}</div></div><div class="flex justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity"><button onclick="updatePenQty('${item.id}', 1)" class="text-duck-water hover:text-blue-600 dark:hover:text-duck-yellow"><i class="fas fa-plus-circle text-lg"></i></button><button onclick="updatePenQty('${item.id}', -1)" class="text-gray-400 hover:text-red-500"><i class="fas fa-minus-circle text-lg"></i></button></div></div></div>`;
    } else if (isZig) {
        div.innerHTML = `<div class="bg-white dark:bg-pond-dark rounded-2xl shadow-sm border-2 border-duck-pale dark:border-pond-light overflow-hidden group hover:shadow-md transition-all hover:-translate-y-1"><div class="relative h-12 w-full flex items-center justify-center zig-gradient border-b-2 border-duck-pale dark:border-pond-light"><div class="absolute left-3 w-4 h-8 rounded-sm shadow-sm border-2 border-white/50" style="background-color: ${item.color}"></div><span class="text-[9px] font-serif text-gray-400 tracking-widest ml-8">CLEAN COLOR Real Brush</span></div><div class="p-4"><div class="flex justify-between items-start mb-2"><div><h4 class="font-bold text-gray-800 dark:text-white text-sm leading-tight">${item.name}</h4><span class="text-[10px] font-bold text-zig-600 dark:text-zig-500 uppercase tracking-widest flex items-center gap-1"><i class="fas fa-paint-brush text-[8px]"></i> ZIG BRUSH</span></div><div class="bg-duck-pale dark:bg-pond-deep dark:text-duck-yellow rounded-lg px-2 py-1 text-xs font-bold">x${item.qty}</div></div><div class="flex justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity"><button onclick="updatePenQty('${item.id}', 1)" class="text-duck-water hover:text-blue-600 dark:hover:text-duck-yellow"><i class="fas fa-plus-circle text-lg"></i></button><button onclick="updatePenQty('${item.id}', -1)" class="text-gray-400 hover:text-red-500"><i class="fas fa-minus-circle text-lg"></i></button></div></div></div>`;
    } else {
        div.innerHTML = `<div class="bg-white dark:bg-pond-dark rounded-2xl shadow-sm border-2 border-duck-pale dark:border-pond-light overflow-hidden group hover:shadow-md transition-all hover:-translate-y-1 relative"><div class="absolute right-0 top-0 bottom-0 w-2 stabilo-pattern border-l-2 border-duck-pale dark:border-pond-light opacity-50"></div><div class="p-4 pr-6"><div class="flex items-center gap-3 mb-2"><div class="w-8 h-8 stabilo-hex shrink-0 shadow-sm border-2 border-white/50" style="background-color:${item.color}"></div><div><h4 class="font-bold text-gray-800 dark:text-white text-sm">${item.name}</h4><span class="text-[10px] font-bold text-orange-500 dark:text-orange-400">POINT 88</span></div></div><div class="flex justify-between items-center border-t-2 border-duck-pale dark:border-pond-light pt-2 mt-2"><span class="text-xs font-bold text-gray-500 dark:text-duck-water">Qty: ${item.qty}</span><div class="flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity"><button onclick="updatePenQty('${item.id}', 1)" class="text-duck-water hover:text-blue-600 dark:hover:text-duck-yellow"><i class="fas fa-plus-circle text-lg"></i></button><button onclick="updatePenQty('${item.id}', -1)" class="text-gray-400 hover:text-red-500"><i class="fas fa-minus-circle text-lg"></i></button></div></div></div></div>`;
    }
    return div;
}
function createTrayItem(item) {
    const div = document.createElement('div');
    let brandLabel = 'STABILO 88'; if (item.brand === 'Sharpie') brandLabel = 'S-GEL'; if (item.brand === 'LePen') brandLabel = 'LE PEN'; if (item.brand === 'Zig') brandLabel = 'ZIG BRUSH';
    div.className = "group flex items-center justify-between p-3 bg-white dark:bg-pond-dark rounded-xl border-2 border-duck-pale dark:border-pond-light hover:border-duck-orange dark:hover:border-duck-yellow transition-all shadow-sm hover:-translate-y-0.5";
    div.innerHTML = `<div class="flex items-center flex-grow h-8"><div class="w-3 h-full rounded-l-lg mr-4 border-2 border-white/30 shadow-sm" style="background-color:${item.color}"></div><div class="flex flex-col justify-center"><span class="text-sm font-bold text-gray-800 dark:text-white leading-none">${item.name}</span><span class="text-[9px] text-gray-400 dark:text-duck-water uppercase tracking-wider font-bold mt-1">${brandLabel}</span></div></div><div class="flex items-center gap-3"><span class="text-xs font-mono font-black bg-duck-pale dark:bg-pond-deep px-3 py-1 rounded-lg text-gray-700 dark:text-duck-yellow">x${item.qty}</span><div class="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity"><button onclick="updatePenQty('${item.id}', 1)" class="w-8 h-8 flex items-center justify-center bg-duck-water/10 dark:bg-pond-light/10 text-duck-water dark:text-duck-yellow rounded-full hover:bg-duck-water/30 dark:hover:bg-pond-light/30 transition-colors"><i class="fas fa-plus text-xs"></i></button><button onclick="updatePenQty('${item.id}', -1)" class="w-8 h-8 flex items-center justify-center bg-gray-100 dark:bg-pond-deep text-gray-400 dark:text-gray-500 rounded-full hover:bg-red-100 hover:text-red-500 transition-colors"><i class="fas fa-minus text-xs"></i></button></div></div>`;
    return div;
}

function createCaseItem(item) {
    const div = document.createElement('div');
    let colorClass = 'bg-gray-800';
    let nameDisplay = item.name.split(' (')[0].substring(0, 10);

    // Apply specific styling classes based on brand or type
    if (item.brand === 'Sharpie' && item.name.includes('Metal')) colorClass = PEN_CATALOG.Sharpie.find(p => p.name === item.name)?.finish || 'bg-gray-400';
    if (item.brand === 'Stabilo') colorClass = 'bg-white';
    if (item.brand === 'LePen') colorClass = 'bg-white';
    if (item.brand === 'Zig') colorClass = 'bg-white';

    // Base div for drag and drop
    div.className = `draggable-item rounded-full shadow-lg ${colorClass} ${item.name.includes('Metal') ? 'metal-finish' : ''}`;
    div.style.backgroundColor = colorClass.startsWith('bg-') ? item.color : '';
    div.style.width = '120px';
    div.style.height = '32px';
    div.style.left = `${item.x || 0}px`;
    div.style.top = `${item.y || 0}px`;
    div.setAttribute('data-id', item.id);
    div.setAttribute('data-color', item.color);
    div.setAttribute('draggable', 'true');

    div.innerHTML = `
        <div class="w-full h-full flex items-center justify-between overflow-hidden">
            <div class="w-4 h-4 rounded-full ml-1 border-2 border-white/50" style="background-color: ${item.color};"></div>
            <span class="text-[8px] text-gray-900 font-bold uppercase select-none mr-2
                ${item.name.includes('Metal') && !item.name.includes('Matte') ? 'text-gray-900' : 'text-white'}
                ${item.name.includes('Matte') || item.name.includes('Midnight') || item.name.includes('Gunmetal') ? 'text-white' : ''}
                ">
                ${nameDisplay}
            </span>
            <i class="fas fa-times-circle text-red-500 text-xs opacity-0 hover:opacity-100 transition-opacity mr-1" onclick="updatePenQty('${item.id}', -1)"></i>
        </div>
    `;

    div.addEventListener('dragstart', dragStart);
    div.addEventListener('touchstart', touchStart);

    return div;
}

// --- Drag and Drop Functions (HTML5 and Touch) ---

function dragStart(e) {
    draggedItem = e.target.closest('.draggable-item');
    if (!draggedItem) return;
    e.dataTransfer.setData('text/plain', draggedItem.getAttribute('data-id'));
    e.dataTransfer.effectAllowed = 'move';
    setTimeout(() => draggedItem.classList.add('dragging'), 0);

    const rect = draggedItem.getBoundingClientRect();
    dragOffset.x = e.clientX - rect.left;
    dragOffset.y = e.clientY - rect.top;
}

function allowDrop(e) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }

function dropItem(e) {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain');
    const pen = document.querySelector(`.draggable-item[data-id="${id}"]`);
    if (!pen) return;

    const caseRect = document.getElementById('case-container').getBoundingClientRect();

    let newX = e.clientX - caseRect.left - dragOffset.x;
    let newY = e.clientY - caseRect.top - dragOffset.y;

    const maxWidth = caseRect.width - pen.offsetWidth;
    const maxHeight = caseRect.height - pen.offsetHeight;

    newX = Math.max(0, Math.min(newX, maxWidth));
    newY = Math.max(0, Math.min(newY, maxHeight));

    // Snap to 5px grid
    newX = Math.round(newX / 5) * 5;
    newY = Math.round(newY / 5) * 5;

    pen.style.left = `${newX}px`;
    pen.style.top = `${newY}px`;
    pen.classList.remove('dragging');

    updatePenPosition(id, newX, newY); // Save position to Firestore
}

// --- Touch Dragging for Mobile ---

function touchStart(e) {
    if (e.target.tagName === 'I') return;
    e.preventDefault();

    const touch = e.changedTouches[0];
    activeTouchId = touch.identifier;
    draggedItem = e.target.closest('.draggable-item');
    if (!draggedItem) return;

    draggedItem.classList.add('dragging');

    const rect = draggedItem.getBoundingClientRect();
    dragOffset.x = touch.clientX - rect.left;
    dragOffset.y = touch.clientY - rect.top;

    draggedItem.style.zIndex = 10;
}

function touchMove(e) {
    if (!draggedItem) return;

    let touch = null;
    for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === activeTouchId) {
            touch = e.changedTouches[i];
            break;
        }
    }

    if (touch) {
        const caseRect = document.getElementById('case-container').getBoundingClientRect();

        let newX = touch.clientX - caseRect.left - dragOffset.x;
        let newY = touch.clientY - caseRect.top - dragOffset.y;

        const maxWidth = caseRect.width - draggedItem.offsetWidth;
        const maxHeight = caseRect.height - draggedItem.offsetHeight;

        newX = Math.max(0, Math.min(newX, maxWidth));
        newY = Math.max(0, Math.min(newY, maxHeight));

        draggedItem.style.left = `${newX}px`;
        draggedItem.style.top = `${newY}px`;
    }
}

function touchEnd(e) {
    if (!draggedItem) return;

    const touch = e.changedTouches[0];
    if (touch && touch.identifier === activeTouchId) {
        draggedItem.classList.remove('dragging');
        draggedItem.style.zIndex = 1;

        const id = draggedItem.getAttribute('data-id');
        const newX = parseFloat(draggedItem.style.left.replace('px', ''));
        const newY = parseFloat(draggedItem.style.top.replace('px', ''));

        updatePenPosition(id, newX, newY); // Save position to Firestore

        draggedItem = null;
        activeTouchId = null;
    }
}

function changeQty(id, d) {
    const item = inventory.find(x => x.id == id);
    if (!item) return;

    // Prevent adding pens via the case view since they are positional
    if (viewMode === 'case' && d > 0) {
        window.alert("Please add new pens using the 'Add Pen' button. The case view is for organization only.");
        return;
    }

    updatePenQty(id, d); // Calls Firestore update
}

function adjustFormQty(n) { const el = document.getElementById('qty-input'); let v = parseInt(el.value)+n; el.value = v<1?1:v; }

function updateStats() {
    const s = inventory.filter(i => i.brand === 'Sharpie').reduce((a,b)=>a+b.qty,0); const st = inventory.filter(i => i.brand === 'Stabilo').reduce((a,b)=>a+b.qty,0); const lp = inventory.filter(i => i.brand === 'LePen').reduce((a,b)=>a+b.qty,0); const zg = inventory.filter(i => i.brand === 'Zig').reduce((a,b)=>a+b.qty,0);
    document.getElementById('stat-sharpie').innerText = s; document.getElementById('stat-stabilo').innerText = st; document.getElementById('stat-lepen').innerText = lp; document.getElementById('stat-zig').innerText = zg;
    const max = Math.max(s, st, lp, zg, 1);
    setTimeout(() => { document.getElementById('bar-sharpie').style.width = `${(s/max)*100}%`; document.getElementById('bar-stabilo').style.width = `${(st/max)*100}%`; document.getElementById('bar-lepen').style.width = `${(lp/max)*100}%`; document.getElementById('bar-zig').style.width = `${(zg/max)*100}%`; }, 50);
}

document.getElementById('add-form').addEventListener('submit', async e => {
    e.preventDefault();
    const brand = document.querySelector('input[name="brand"]:checked').value;
    const name = document.getElementById('name-input').value;
    const color = document.getElementById('color-input').value;
    const qty = parseInt(document.getElementById('qty-input').value);

    if (!userId) {
        window.alert("App is still connecting to database. Please wait a moment.");
        return;
    }

    // Generate a temporary ID (will become Firestore Doc ID if new)
    const tempId = Date.now().toString();

    let existing = inventory.find(i => i.name === name && i.color === color);

    if(existing) {
        // If exists, just update quantity
        await updatePenQty(existing.id, qty);
    } else {
        // New pen - create it
        const newPen = {
            brand,
            name,
            color,
            qty,
            // Initial random position for case view
            x: Math.floor(Math.random() * 200),
            y: Math.floor(Math.random() * 50)
        };
        // Set the document using the unique brand/name/color combo as ID, or use a generated ID
        await setDoc(doc(db, `artifacts/${appId}/public/data/pens`, tempId), newPen);
    }

    toggleModal('add-modal');
});

// The following functions related to import/export need to be updated to handle Firestore document IDs

function exportData() {
    const a = document.createElement('a');
    a.href = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(inventory));
    a.download = "duckie-pen-pond.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
}

async function importData(input) {
    const f = input.files[0];
    if(!f) return;
    const r = new FileReader();
    r.onload = async e => {
        try {
            const importedPens = JSON.parse(e.target.result);
            const batch = writeBatch(db);

            if (!window.confirm(`Importing ${importedPens.length} pens will overwrite any existing data. Proceed?`)) return;

            // 1. Delete all existing pens first (for a clean restore)
            await clearAllData();

            // 2. Add imported pens
            importedPens.forEach(item => {
                // Use original Firestore ID if available, otherwise generate a unique one
                const id = item.id || Date.now().toString() + Math.random().toString().substring(2, 5);

                    // Ensure imported items have positions
                if (item.x === undefined || item.y === undefined) {
                    item.x = Math.floor(Math.random() * 200);
                    item.y = Math.floor(Math.random() * 50);
                }

                // Remove 'id' from the object before saving as it's the doc ID
                const { id: _, ...data } = item;
                batch.set(doc(db, `artifacts/${appId}/public/data/pens`, id), data);
            });

            await batch.commit();
            window.alert("Pond restored successfully!");
        } catch(x){
            window.alert("Error refilling the pond. File format may be incorrect: " + x.message);
            console.error("Import Error:", x);
        }
    };
    r.readAsText(f);
}

function processImage(input) {
        const f = input.files[0];
        if(!f) return;
        document.getElementById('scan-overlay').classList.remove('hidden');
        document.getElementById('scan-overlay').classList.add('flex');
        document.getElementById('scan-preview').src = URL.createObjectURL(f);
        document.getElementById('scan-preview').classList.remove('hidden');
        document.getElementById('scan-line').classList.remove('hidden');
        document.getElementById('scan-status').innerHTML = '<i class="fas fa-camera animate-pulse"></i> Scanning...';

        Tesseract.recognize(f, 'eng').then(({ data: { text } }) => {
        document.getElementById('scan-line').classList.add('hidden');
        const matches = findAllMatches(text);
        if(matches.length === 1) fillFormWithItem(matches[0]);
        else if(matches.length > 1) showScanResults(matches);
        else document.getElementById('scan-status').innerHTML = '<i class="fas fa-times-circle text-red-500"></i> No pens found in water.';
        }).catch(err => {
        document.getElementById('scan-status').innerHTML = '<i class="fas fa-exclamation-triangle text-red-500"></i> Scan Error.';
        console.error("Tesseract Error:", err);
        });
    }

    function findAllMatches(text) {
        const clean = text.replace(/[^a-zA-Z0-9\/ ]/g, "").toUpperCase();
        const matches = [];
        const all = [...PEN_CATALOG.Sharpie, ...PEN_CATALOG.Stabilo, ...PEN_CATALOG.LePen, ...PEN_CATALOG.Zig];
        let m;
        const re = /(88|0[0-9]{2})[\/\s]?([0-9]{2,3})/g;
        while ((m = re.exec(clean)) !== null) {
            let item = all.find(p => p.id === `88/${m[2]}`);
            if(item && !matches.some(x=>x.id===item.id)) matches.push(item);
            item = all.find(p => p.id === m[0] || p.id === m[2]);
            if(item && !matches.some(x=>x.id===item.id)) matches.push(item);
        }
        all.forEach(p => {
            let k = p.name.toUpperCase().replace(" BARREL","").replace(" (BLACK INK)","").split(' (')[0];
            if(k.length>3 && clean.includes(k) && !matches.some(x=>x.id===p.id)) matches.push(p);
        });
        return matches;
    }

    function showScanResults(items) {
        const l = document.getElementById('scan-list');
        l.innerHTML='';
        document.getElementById('scan-results-container').classList.remove('hidden');
        items.forEach(i => {
            const d = document.createElement('div');
            d.className = "flex justify-between items-center p-3 bg-white dark:bg-pond-dark border-2 border-duck-pale dark:border-pond-light rounded-xl text-xs font-bold shadow-sm mb-2";
            d.innerHTML = `<span class="text-gray-800 dark:text-white">${i.name}</span><i class="fas fa-check-circle text-green-500 text-lg"></i>`;
            l.appendChild(d);
        });
        document.getElementById('scan-add-btn').onclick = async () => {
            const batch = writeBatch(db);
            items.forEach(i => {
                let brand = 'Stabilo';
                if(i.id.includes('SG')) brand='Sharpie';
                if(i.id.includes('LP')) brand='LePen';
                if(i.id.match(/^\d{3}$/)) brand='Zig';

                const existing = inventory.find(p => p.name === i.name && p.color === i.hex);

                if (existing) {
                    batch.update(doc(db, `artifacts/${appId}/public/data/pens`, existing.id), { qty: existing.qty + 1 });
                } else {
                    const id = Date.now().toString() + Math.random().toString().substring(2, 5);
                    batch.set(doc(db, `artifacts/${appId}/public/data/pens`, id), {
                    brand, name: i.name, color: i.hex, qty: 1,
                    x: Math.floor(Math.random() * 200),
                    y: Math.floor(Math.random() * 50)
                    });
                }
            });
            await batch.commit();
            cancelScan();
            toggleModal('add-modal');
        };
    }

    function fillFormWithItem(i) {
        let b = 'Stabilo';
        if(i.id.includes('SG')) b='Sharpie';
        if(i.id.includes('LP')) b='LePen';
        if(i.id.match(/^\d{3}$/)) b='Zig';
        const r = document.getElementsByName('brand');
        for(let x of r) if(x.value===b) x.checked=true;
        updateCatalogList();
        document.getElementById('name-input').value = i.name;
        document.getElementById('color-input').value = i.hex;
        cancelScan();
    }

    function cancelScan() {
        document.getElementById('scan-overlay').classList.add('hidden');
        document.getElementById('scan-overlay').classList.remove('flex');
        document.getElementById('scan-input').value='';
        document.getElementById('scan-results-container').classList.add('hidden');
        document.getElementById('scan-status').innerHTML = '<i class="fas fa-camera animate-pulse"></i> Scanning...';
    }

    function addCollection(type) {
        let items = [];
        let brand = 'Stabilo';
        if(type==='arty') items = PEN_CATALOG.Stabilo.filter(i => ['88/87','88/67','88/37','88/47','88/86'].includes(i.id));
        if(type==='neon') items = PEN_CATALOG.Stabilo.filter(i => i.id.startsWith('88/0'));
        if(type==='retro') {
            brand = 'LePen';
            items = PEN_CATALOG.LePen.filter(i => i.type === 'Retro');
        }
        if(items.length && window.confirm(`Add ${items.length} pens to your pond?`)) {
            const batch = writeBatch(db);
            items.forEach(i => {
                const existing = inventory.find(p => p.name === i.name && p.color === i.hex);

                if (existing) {
                        batch.update(doc(db, `artifacts/${appId}/public/data/pens`, existing.id), { qty: existing.qty + 1 });
                } else {
                    const id = Date.now().toString() + Math.random().toString().substring(2, 5);
                    batch.set(doc(db, `artifacts/${appId}/public/data/pens`, id), {
                    brand, name: i.name, color: i.hex, qty: 1,
                    x: Math.floor(Math.random() * 200),
                    y: Math.floor(Math.random() * 50)
                    });
                }
            });
            batch.commit();
        }
    }
