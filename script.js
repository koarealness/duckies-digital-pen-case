import { PEN_CATALOG, FIREBASE_COLLECTION_PATH } from './config.js';

// --- UTILITY FUNCTIONS ---

/**
 * Creates a debounced function that delays invoking func until after
 * wait milliseconds have elapsed since the last time the debounced function was invoked.
 */
function debounce(func, wait) {
    let timeout;
    return function(...args) {
        const context = this;
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(context, args), wait);
    };
}

/**
 * Generates a unique, predictable ID based on pen properties for use as Firestore Doc ID.
 * This ensures identical pens (by brand, name, color) share the same document.
 */
function generateCatalogId(brand, name, color) {
    // Clean up name/color to create a stable, URL-safe key.
    const cleanName = name.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const cleanColor = color.replace('#', '');
    return `${brand.substring(0, 3).toUpperCase()}-${cleanName}-${cleanColor}`;
}

// NOTE: PEN_CATALOG and FIREBASE_COLLECTION_PATH constants must be imported
// or defined globally when running this updated script.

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
    return collection(db, FIREBASE_COLLECTION_PATH(appId));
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

// ORIGINAL: This is now called by debouncedUpdatePenPosition
async function updatePenPosition(id, x, y) {
    if (!userId) return;
    try {
            const penRef = doc(db, `artifacts/${appId}/public/data/pens`, id.toString());
            await updateDoc(penRef, { x: x, y: y });
    } catch (error) {
            console.error("Error updating position:", error);
    }
}

// NEW: Debounced version for drag-and-drop
const debouncedUpdatePenPosition = debounce(updatePenPosition, 300);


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

// REFACTOR: Wish List Dropdown Filter
function updateCatalogList() {
    const brand = document.querySelector('input[name="brand"]:checked').value;
    const select = document.getElementById('catalog-select');

    // 1. Get a set of IDs for all collected pens
    const collectedPenIds = new Set(inventory.map(i => i.id));

    // PEN_CATALOG is expected to be available globally or imported
    const items = PEN_CATALOG[brand] || [];
    select.innerHTML = '<option value="">-- Pick a Color (Wish List) --</option>';

    // 2. Filter the catalog to keep only uncollected pens
    const uncollectedItems = items.filter(item => {
        // Generate the predictable ID for the catalog item
        const penId = generateCatalogId(brand, item.name, item.hex);
        return !collectedPenIds.has(penId);
    });

    // If no items remain, show a message
    if (uncollectedItems.length === 0) {
        select.innerHTML = '<option value="">-- Collection Complete! --</option>';
        return;
    }

    if (brand === 'Sharpie') {
        // 3. Apply the filter to categories (Sharpie logic retained for structure)
        const plastics = uncollectedItems.filter(i => i.type === 'Plastic').sort((a,b) => a.name.localeCompare(b.name));
        const metals = uncollectedItems.filter(i => i.type === 'Metal').sort((a,b) => a.name.localeCompare(b.name));

        if(plastics.length) { const grp = document.createElement('optgroup'); grp.label = "Plastic Barrels (Missing)"; plastics.forEach(i => appendOpt(grp, i)); select.appendChild(grp); }
        if(metals.length) { const grp = document.createElement('optgroup'); grp.label = "Metal Barrels (Missing)"; metals.forEach(i => appendOpt(grp, i)); select.appendChild(grp); }
    } else if (brand === 'LePen') {
        // 3. Apply the filter to categories (LePen logic retained for structure)
        ['Standard', 'Pastel', 'Neon', 'Retro'].forEach(type => {
            const groupItems = uncollectedItems.filter(i => i.type === type).sort((a,b) => a.name.localeCompare(b.name));
            if(groupItems.length) { const grp = document.createElement('optgroup'); grp.label = `${type} Collection (Missing)`; groupItems.forEach(i => appendOpt(grp, i)); select.appendChild(grp); }
        });
    } else {
        // 3. Sort remaining Stabilo/Zig items
        uncollectedItems.sort((a, b) => {
            const nA = (a.id.match(/\/(\d+)$/)||[])[1] || a.id;
            const nB = (b.id.match(/\/(\d+)$/)||[])[1] || b.id;
            return (nA && nB && !isNaN(nA) && !isNaN(nB)) ? parseInt(nA) - parseInt(nB) : a.name.localeCompare(b.name);
        });
        uncollectedItems.forEach(i => appendOpt(select, i));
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

// REFACTOR: Catalog Grouping in Render
function render() {
    let container;
    if (viewMode === 'grid') container = inventoryGrid;
    else if (viewMode === 'tray') container = inventoryTray;
    else if (viewMode === 'case') container = caseContainer;

    if (!container) return;
    container.innerHTML = '';

    // 1. Filter the inventory based on search/filters
    const filtered = inventory.filter(i => {
        const brandMatch = currentFilter === 'all' || i.brand === currentFilter;
        const searchMatch = i.name.toLowerCase().includes(currentSearch);
        return brandMatch && searchMatch;
    });

    if(filtered.length === 0) { emptyState.classList.remove('hidden'); return; }
    emptyState.classList.add('hidden');

    // 2. Group the filtered pens by brand (Catalog grouping logic)
    const groupedPens = filtered.reduce((acc, item) => {
        if (!acc[item.brand]) {
            acc[item.brand] = [];
        }
        acc[item.brand].push(item);
        return acc;
    }, {});

    // 3. Define a consistent order for the groups
    const brandOrder = ['Sharpie', 'Stabilo', 'LePen', 'Zig'];
    const sortedBrands = brandOrder.filter(brand => groupedPens[brand]);

    // 4. Iterate and render each group with a header
    sortedBrands.forEach(brand => {
        const pensInGroup = groupedPens[brand];
        const totalQty = pensInGroup.reduce((sum, pen) => sum + pen.qty, 0);

        // --- Create Group Header ---
        const header = document.createElement('h3');
        let headerColorClass = '';
        if (brand === 'Sharpie') headerColorClass = 'text-gray-800 dark:text-duck-pale';
        else if (brand === 'Stabilo') headerColorClass = 'text-orange-500';
        else if (brand === 'LePen') headerColorClass = 'text-lepen-500';
        else if (brand === 'Zig') headerColorClass = 'text-zig-500';

        // NOTE: col-span-full is critical for Grid view to place the header across all columns
        header.className = `col-span-full font-black text-xl uppercase tracking-wider mt-6 mb-2 pt-2 border-t-2 border-duck-yellow dark:border-pond-dark ${headerColorClass}`;
        header.innerHTML = `${brand} Collection (${totalQty} Pens Owned)`;
        container.appendChild(header);

        // --- Render Items in Group ---
        pensInGroup.forEach(item => {
            if (viewMode === 'grid') container.appendChild(createGridCard(item));
            else if (viewMode === 'tray') container.appendChild(createTrayItem(item));
            // Case view is intentionally skipped here as it uses absolute positioning on caseContainer directly.
        });
    });
}

function createGridCard(item) {
    const div = document.createElement('div');
    const isSharpie = item.brand === 'Sharpie'; const isMetal = item.name.includes('Metal'); const isLePen = item.brand === 'LePen'; const isZig = item.brand === 'Zig';
    let finishClass = 'bg-gray-900'; let textColor = 'text-white';
    if(isSharpie && isMetal) {
        // PEN_CATALOG is used here (assumed global/imported)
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

    // MODIFIED: Use the debounced function
    debouncedUpdatePenPosition(id, newX, newY);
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

        // MODIFIED: Use the debounced function
        debouncedUpdatePenPosition(id, newX, newY);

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

// MODIFIED: Simplified and more scalable stat update logic
function updateStats() {
    const brandStats = {
        Sharpie: 0, Stabilo: 0, LePen: 0, Zig: 0 // Easily extendable
    };

    inventory.forEach(item => {
        if (brandStats.hasOwnProperty(item.brand)) {
            brandStats[item.brand] += item.qty;
        }
    });

    const s = brandStats.Sharpie;
    const st = brandStats.Stabilo;
    const lp = brandStats.LePen;
    const zg = brandStats.Zig;

    document.getElementById('stat-sharpie').innerText = s;
    document.getElementById('stat-stabilo').innerText = st;
    document.getElementById('stat-lepen').innerText = lp;
    document.getElementById('stat-zig').innerText = zg;

    const max = Math.max(s, st, lp, zg, 1);
    setTimeout(() => {
        document.getElementById('bar-sharpie').style.width = `${(s/max)*100}%`;
        document.getElementById('bar-stabilo').style.width = `${(st/max)*100}%`;
        document.getElementById('bar-lepen').style.width = `${(lp/max)*100}%`;
        document.getElementById('bar-zig').style.width = `${(zg/max)*100}%`;
    }, 50);
}

// REFACTOR: Add Form Submission (uses generateCatalogId for merging)
document.getElementById('add-form').addEventListener('submit', async e => {
    e.preventDefault();
    const brand = document.querySelector('input[name="brand"]:checked').value;
    const name = document.getElementById('name-input').value.trim();
    const color = document.getElementById('color-input').value;
    const qty = parseInt(document.getElementById('qty-input').value);

    if (!userId || !name) {
        window.alert("App is still connecting to database or pen name is missing.");
        return;
    }

    // 1. Generate a predictable ID based on item properties
    const penId = generateCatalogId(brand, name, color);
    const penRef = doc(db, getCollectionRef().path, penId);

    // 2. Check if the pen exists in the currently synced inventory (optimistic check)
    let existing = inventory.find(i => i.id === penId);

    if(existing) {
        // If exists, just update quantity using the existing document ID
        await updateDoc(penRef, { qty: existing.qty + qty });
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
        // 3. Use the calculated penId as the Firestore Document ID
        await setDoc(penRef, newPen);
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
                // Generate predictable ID if missing (or use existing ID as doc ID)
                const id = generateCatalogId(item.brand, item.name, item.color) || item.id || Date.now().toString() + Math.random().toString().substring(2, 5);

                // Ensure imported items have positions
                if (item.x === undefined || item.y === undefined) {
                    item.x = Math.floor(Math.random() * 200);
                    item.y = Math.floor(Math.random() * 50);
                }

                // Remove 'id' from the object before saving as it's the doc ID
                const { id: _, ...data } = item;
                batch.set(doc(db, getCollectionRef().path, id), data);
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

// REFACTOR: Scan Results (uses generateCatalogId for merging)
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

            // Generate a predictable ID for the scanned pen
            const penId = generateCatalogId(brand, i.name, i.hex);
            const penRef = doc(db, getCollectionRef().path, penId);

            const existing = inventory.find(p => p.id === penId);

            if (existing) {
                // If exists, update the quantity (merge)
                batch.update(penRef, { qty: existing.qty + 1 });
            } else {
                // If new, set the document using the predictable penId
                batch.set(penRef, {
                    brand,
                    name: i.name,
                    color: i.hex,
                    qty: 1,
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

// REFACTOR: Quick Collection (uses generateCatalogId for merging)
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
            // Generate a predictable ID for the quick collection pen
            const penId = generateCatalogId(brand, i.name, i.hex);
            const penRef = doc(db, getCollectionRef().path, penId);

            const existing = inventory.find(p => p.id === penId);

            if (existing) {
                    // If exists, update the quantity (merge)
                    batch.update(penRef, { qty: existing.qty + 1 });
            } else {
                // If new, set the document using the predictable penId
                batch.set(penRef, {
                    brand,
                    name: i.name,
                    color: i.hex,
                    qty: 1,
                    x: Math.floor(Math.random() * 200),
                    y: Math.floor(Math.random() * 50)
                });
            }
        });
        batch.commit();
    }
}

// Expose functions to window so inline HTML handlers work
window.updateCatalogList = updateCatalogList;
window.fillFromCatalog = fillFromCatalog;
window.toggleModal = toggleModal;
window.setView = setView;
window.toggleDarkMode = toggleDarkMode;
window.handleSearch = handleSearch;
window.filterView = filterView;
window.updatePenQty = updatePenQty;
window.adjustFormQty = adjustFormQty;
window.exportData = exportData;
window.importData = importData;
window.processImage = processImage;
window.cancelScan = cancelScan;
window.addCollection = addCollection;
window.clearAllData = clearAllData;
