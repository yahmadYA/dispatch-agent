#!/usr/bin/env python3
"""
Generates js/data/seed-data.js: warehouses, locations, technicians, and starting inventory.

Run from the project folder:   python3 data-tools/generate_seed_data.py
Then open the site and use Admin > Reset demo data to load the new data.

The output is deterministic (fixed random seed), so running it twice gives the same file.
Edit the lists below to change cities, counts, specialties or stock levels. The specialty, tool,
certification and part names must match the vocabulary in js/rules.js (the tests check this).
"""
import json
import math
import pathlib
import random

rng = random.Random(2026)
OUT = pathlib.Path(__file__).resolve().parent.parent / "js" / "data" / "seed-data.js"

# ---------------------------------------------------------------- vocabulary (must match js/rules.js)

SPECIALTIES = ["NETWORKING", "STRUCTURED_CABLING", "FIBER_OPTICS", "POS", "PRINTERS_PERIPHERALS",
               "SERVERS", "WORKSTATIONS", "SECURITY_SYSTEMS", "TELEPHONY"]

# What a technician with each specialty usually carries and holds. Used to build realistic kits.
PROFILE = {
    "NETWORKING": {
        "tools": ["cable tester", "console cable kit", "diagnostic laptop"],
        "skills": ["Cisco CCNA", "CompTIA Network+"],
        "van": {"SW-24P": 1, "RTR-BR": 1, "SFP-10G": 2, "AP-WIFI": 1, "CAB-CAT6-PATCH": 10},
    },
    "STRUCTURED_CABLING": {
        "tools": ["cable tester", "wire toner", "crimping tool", "punch-down tool", "cable certifier", "label maker"],
        "skills": ["BICSI Installer", "Low-voltage license"],
        "van": {"CAB-CAT6-BOX": 1, "CON-RJ45": 2, "JACK-KEYSTONE": 12, "CAB-CAT6-PATCH": 10, "PATCH-PANEL": 1},
    },
    "FIBER_OPTICS": {
        "tools": ["fusion splicer", "fiber cleaver", "OTDR", "optical power meter", "fiber cleaning kit"],
        "skills": ["FOA CFOT", "BICSI Installer"],
        "van": {"CAB-FIBER-PATCH": 6, "CAB-FIBER-SPOOL": 1, "CON-FIBER": 12, "SFP-10G": 2},
    },
    "POS": {
        "tools": ["diagnostic laptop", "multimeter"],
        "skills": ["POS vendor certification", "CompTIA A+"],
        "van": {"POS-TERM": 1, "POS-PINPAD": 2, "POS-SCANNER": 1, "PRN-RECEIPT": 1},
    },
    "PRINTERS_PERIPHERALS": {
        "tools": ["printer repair kit", "multimeter"],
        "skills": ["CompTIA A+"],
        "van": {"PRN-MAINT": 1, "PRN-RECEIPT": 1, "POS-SCANNER": 1},
    },
    "SERVERS": {
        "tools": ["diagnostic laptop", "console cable kit", "multimeter"],
        "skills": ["CompTIA Server+"],
        "van": {"SRV-HDD": 2, "RAM-16": 2, "UPS-BATT": 1},
    },
    "WORKSTATIONS": {
        "tools": ["diagnostic laptop"],
        "skills": ["CompTIA A+"],
        "van": {"LAPTOP": 1, "SSD-1TB": 2, "RAM-16": 2, "PSU-ATX": 1},
    },
    "SECURITY_SYSTEMS": {
        "tools": ["camera tester", "multimeter", "wire toner"],
        "skills": ["Alarm/CCTV license", "CompTIA Security+", "Low-voltage license"],
        "van": {"CAM-IP": 2, "NVR-HDD": 1, "POE-INJ": 2},
    },
    "TELEPHONY": {
        "tools": ["wire toner", "punch-down tool", "multimeter"],
        "skills": ["VoIP certification"],
        "van": {"PHN-VOIP": 3, "POE-INJ": 2},
    },
}
EXTRA_SKILLS = ["OSHA 10", "CompTIA A+", "CompTIA Network+", "CompTIA Security+"]
EXTRA_TOOLS = ["label maker", "multimeter", "wire toner", "cable tester"]

# Starting stock in each warehouse: (low, high) range per part. A few are deliberately set low so the
# low-stock warning has something to show.
WAREHOUSE_STOCK = {
    "CAB-CAT6-PATCH": (150, 400), "CAB-CAT6-BOX": (12, 30), "CAB-FIBER-PATCH": (50, 120),
    "CAB-FIBER-SPOOL": (6, 14), "CON-RJ45": (25, 60), "CON-FIBER": (60, 200), "JACK-KEYSTONE": (60, 200),
    "PATCH-PANEL": (6, 15), "SW-24P": (5, 12), "RTR-BR": (4, 9), "AP-WIFI": (8, 20), "SFP-10G": (12, 30),
    "POE-INJ": (12, 30), "POS-TERM": (5, 12), "POS-PINPAD": (10, 25), "POS-SCANNER": (10, 25),
    "PRN-RECEIPT": (8, 18), "PRN-MAINT": (8, 18), "LAPTOP": (6, 14), "SSD-1TB": (12, 30), "RAM-16": (12, 30),
    "PSU-ATX": (8, 16), "SRV-HDD": (10, 24), "UPS-BATT": (8, 16), "CAM-IP": (10, 24), "NVR-HDD": (5, 12),
    "PHN-VOIP": (12, 30),
}
LOW_STOCK_DEMO = {("WH-SE", "POS-TERM"): 2, ("WH-WC", "SW-24P"): 1, ("WH-MT", "CAB-FIBER-SPOOL"): 2,
                  ("WH-NE", "UPS-BATT"): 3, ("WH-SC", "CAM-IP"): 4}

# ---------------------------------------------------------------- places

def region_of(state):
    if state in {"ME", "NH", "VT", "MA", "RI", "CT", "NY", "NJ", "PA", "MD", "DE", "DC"}: return "Northeast"
    if state in {"NC", "SC", "GA", "FL", "TN", "AL", "MS", "LA", "KY", "VA", "WV"}: return "Southeast"
    if state in {"IL", "WI", "MI", "OH", "IN", "MN", "IA", "MO", "KS", "NE", "ND", "SD"}: return "Midwest"
    if state in {"TX", "OK", "AR", "NM"}: return "South Central"
    if state in {"CO", "UT", "ID", "WY", "MT"}: return "Mountain"
    return "West"

WAREHOUSES = [
    ("WH-NE", "Northeast Warehouse", "Edison", "NJ", "08837", 40.5187, -74.4121),
    ("WH-SE", "Southeast Warehouse", "McDonough", "GA", "30253", 33.4473, -84.1469),
    ("WH-MW", "Midwest Warehouse", "Joliet", "IL", "60436", 41.5250, -88.0817),
    ("WH-SC", "South Central Warehouse", "Grand Prairie", "TX", "75050", 32.7460, -96.9978),
    ("WH-MT", "Mountain Warehouse", "Aurora", "CO", "80011", 39.7294, -104.8319),
    ("WH-WC", "West Coast Warehouse", "Ontario", "CA", "91761", 34.0633, -117.6509),
]

# (id, name, address, city, state, zip, lat, lon). The first five are the original demo IDs.
LOCATIONS = [
    ("STR-0101", "Chicago Loop Store", "1 N State St", "Chicago", "IL", "60602", 41.8820, -87.6278),
    ("STR-0202", "Milwaukee Downtown Store", "400 W Wisconsin Ave", "Milwaukee", "WI", "53203", 43.0389, -87.9150),
    ("STR-0303", "Dallas Galleria Store", "13350 Dallas Pkwy", "Dallas", "TX", "75240", 32.9308, -96.8200),
    ("STR-0404", "Atlanta Midtown Store", "999 Peachtree St NE", "Atlanta", "GA", "30309", 33.7810, -84.3830),
    ("DEPT-0501", "Chicago HQ - Accounting Dept", "233 S Wacker Dr", "Chicago", "IL", "60606", 41.8789, -87.6359),
    # Northeast
    ("STR-0510", "New York Herald Square Store", "151 W 34th St", "New York", "NY", "10001", 40.7505, -73.9885),
    ("STR-0511", "Boston Back Bay Store", "800 Boylston St", "Boston", "MA", "02199", 42.3480, -71.0820),
    ("STR-0512", "Philadelphia Center City Store", "1625 Chestnut St", "Philadelphia", "PA", "19103", 39.9515, -75.1680),
    ("STR-0513", "Pittsburgh Downtown Store", "301 Fifth Ave", "Pittsburgh", "PA", "15222", 40.4410, -79.9990),
    ("STR-0514", "Baltimore Harbor Store", "201 E Pratt St", "Baltimore", "MD", "21202", 39.2860, -76.6100),
    ("STR-0515", "Washington Metro Center Store", "1100 G St NW", "Washington", "DC", "20005", 38.8985, -77.0270),
    ("DC-0901", "Allentown Distribution Center", "7000 Snowdrift Rd", "Allentown", "PA", "18106", 40.5590, -75.5600),
    # Southeast
    ("STR-0520", "Charlotte Uptown Store", "200 S Tryon St", "Charlotte", "NC", "28202", 35.2260, -80.8450),
    ("STR-0521", "Raleigh Downtown Store", "150 Fayetteville St", "Raleigh", "NC", "27601", 35.7770, -78.6390),
    ("STR-0522", "Miami Brickell Store", "701 S Miami Ave", "Miami", "FL", "33131", 25.7670, -80.1930),
    ("STR-0523", "Orlando Downtown Store", "55 W Church St", "Orlando", "FL", "32801", 28.5410, -81.3800),
    ("STR-0524", "Tampa Westshore Store", "4100 W Kennedy Blvd", "Tampa", "FL", "33609", 27.9450, -82.5160),
    ("STR-0525", "Nashville Broadway Store", "300 Broadway", "Nashville", "TN", "37201", 36.1610, -86.7770),
    ("STR-0526", "New Orleans Canal St Store", "800 Canal St", "New Orleans", "LA", "70112", 29.9530, -90.0700),
    ("DEPT-0502", "Atlanta Customer Service Center", "1100 Peachtree St NE", "Atlanta", "GA", "30309", 33.7860, -84.3840),
    ("DC-0902", "Memphis Distribution Center", "4500 Airways Blvd", "Memphis", "TN", "38116", 35.0500, -89.9800),
    # Midwest
    ("STR-0530", "Detroit Campus Martius Store", "1001 Woodward Ave", "Detroit", "MI", "48226", 42.3320, -83.0470),
    ("STR-0531", "Columbus Short North Store", "800 N High St", "Columbus", "OH", "43215", 39.9780, -83.0030),
    ("STR-0532", "Indianapolis Circle Store", "49 W Maryland St", "Indianapolis", "IN", "46204", 39.7670, -86.1600),
    ("STR-0533", "Minneapolis Nicollet Store", "900 Nicollet Mall", "Minneapolis", "MN", "55402", 44.9740, -93.2740),
    ("STR-0534", "St. Louis Downtown Store", "601 Washington Ave", "St. Louis", "MO", "63101", 38.6310, -90.1910),
    ("STR-0535", "Kansas City Plaza Store", "4750 Broadway Blvd", "Kansas City", "MO", "64112", 39.0420, -94.5920),
    ("DEPT-0503", "Chicago HQ - IT Operations Dept", "233 S Wacker Dr", "Chicago", "IL", "60606", 41.8789, -87.6359),
    ("DEPT-0504", "Chicago HQ - Human Resources Dept", "233 S Wacker Dr", "Chicago", "IL", "60606", 41.8789, -87.6359),
    ("DC-0903", "Columbus Distribution Center", "6500 Alum Creek Dr", "Groveport", "OH", "43125", 39.8790, -82.8840),
    # South Central
    ("STR-0540", "Houston Galleria Store", "5085 Westheimer Rd", "Houston", "TX", "77056", 29.7390, -95.4610),
    ("STR-0541", "Austin Downtown Store", "500 Congress Ave", "Austin", "TX", "78701", 30.2670, -97.7430),
    ("STR-0542", "San Antonio Riverwalk Store", "849 E Commerce St", "San Antonio", "TX", "78205", 29.4230, -98.4860),
    ("STR-0543", "Oklahoma City Bricktown Store", "100 E Sheridan Ave", "Oklahoma City", "OK", "73104", 35.4660, -97.5110),
    ("DEPT-0505", "Dallas Regional Office - Finance Dept", "2200 Ross Ave", "Dallas", "TX", "75201", 32.7880, -96.7990),
    # Mountain
    ("STR-0550", "Denver 16th Street Store", "1600 California St", "Denver", "CO", "80202", 39.7460, -104.9900),
    ("STR-0551", "Salt Lake City Center Store", "50 S Main St", "Salt Lake City", "UT", "84101", 40.7680, -111.8910),
    ("STR-0552", "Boise Downtown Store", "800 W Main St", "Boise", "ID", "83702", 43.6160, -116.2030),
    # West
    ("STR-0560", "Los Angeles Downtown Store", "700 W 7th St", "Los Angeles", "CA", "90017", 34.0480, -118.2590),
    ("STR-0561", "San Diego Gaslamp Store", "400 Fifth Ave", "San Diego", "CA", "92101", 32.7110, -117.1600),
    ("STR-0562", "San Francisco Union Square Store", "170 O'Farrell St", "San Francisco", "CA", "94102", 37.7860, -122.4070),
    ("STR-0563", "Seattle Pine Street Store", "1600 Pine St", "Seattle", "WA", "98101", 47.6150, -122.3270),
    ("STR-0564", "Portland Pioneer Store", "700 SW 5th Ave", "Portland", "OR", "97204", 45.5190, -122.6780),
    ("STR-0565", "Phoenix Downtown Store", "1 E Washington St", "Phoenix", "AZ", "85004", 33.4480, -112.0740),
    ("STR-0566", "Las Vegas Strip Store", "3200 Las Vegas Blvd S", "Las Vegas", "NV", "89109", 36.1270, -115.1680),
    ("DEPT-0506", "Phoenix Call Center", "2000 E Camelback Rd", "Phoenix", "AZ", "85016", 33.5090, -112.0360),
    ("DC-0904", "Riverside Distribution Center", "1900 Iowa Ave", "Riverside", "CA", "92507", 33.9900, -117.3500),
]

# Technician home bases: (city, state, zip, lat, lon, how many technicians to place there)
TECH_HOMES = [
    ("New York", "NY", "10016", 40.7460, -73.9780, 3), ("Jersey City", "NJ", "07302", 40.7180, -74.0430, 1),
    ("Boston", "MA", "02127", 42.3350, -71.0490, 2), ("Philadelphia", "PA", "19146", 39.9390, -75.1800, 2),
    ("Pittsburgh", "PA", "15213", 40.4440, -79.9530, 1), ("Baltimore", "MD", "21230", 39.2700, -76.6250, 1),
    ("Arlington", "VA", "22201", 38.8860, -77.0950, 2), ("Allentown", "PA", "18102", 40.6020, -75.4710, 1),
    ("Buffalo", "NY", "14201", 42.8990, -78.8860, 1),
    ("Charlotte", "NC", "28203", 35.2090, -80.8590, 2), ("Raleigh", "NC", "27605", 35.7900, -78.6530, 1),
    ("Miami", "FL", "33135", 25.7660, -80.2320, 2), ("Orlando", "FL", "32803", 28.5550, -81.3510, 1),
    ("Tampa", "FL", "33606", 27.9320, -82.4630, 1), ("Jacksonville", "FL", "32207", 30.3020, -81.6450, 1),
    ("Nashville", "TN", "37206", 36.1760, -86.7400, 2), ("Memphis", "TN", "38104", 35.1350, -90.0060, 1),
    ("New Orleans", "LA", "70115", 29.9250, -90.0900, 1), ("Birmingham", "AL", "35205", 33.4950, -86.8070, 1),
    ("Detroit", "MI", "48201", 42.3470, -83.0600, 2), ("Columbus", "OH", "43201", 39.9900, -83.0000, 2),
    ("Cleveland", "OH", "44113", 41.4820, -81.6990, 1), ("Cincinnati", "OH", "45202", 39.1040, -84.5100, 1),
    ("Indianapolis", "IN", "46202", 39.7810, -86.1580, 1), ("Minneapolis", "MN", "55408", 44.9480, -93.2900, 2),
    ("St. Louis", "MO", "63110", 38.6270, -90.2600, 1), ("Kansas City", "MO", "64111", 39.0580, -94.5960, 1),
    ("Omaha", "NE", "68102", 41.2570, -95.9340, 1), ("Naperville", "IL", "60540", 41.7640, -88.1530, 1),
    ("Evanston", "IL", "60201", 42.0450, -87.6880, 1), ("Waukesha", "WI", "53186", 43.0120, -88.2310, 1),
    ("Houston", "TX", "77006", 29.7410, -95.3910, 2), ("Austin", "TX", "78704", 30.2440, -97.7650, 2),
    ("San Antonio", "TX", "78212", 29.4630, -98.4950, 1), ("Oklahoma City", "OK", "73103", 35.4900, -97.5250, 1),
    ("Plano", "TX", "75074", 33.0200, -96.6990, 1), ("Albuquerque", "NM", "87102", 35.0840, -106.6500, 1),
    ("Denver", "CO", "80203", 39.7310, -104.9810, 2), ("Salt Lake City", "UT", "84102", 40.7580, -111.8700, 2),
    ("Boise", "ID", "83702", 43.6200, -116.2100, 1),
    ("Los Angeles", "CA", "90026", 34.0770, -118.2610, 3), ("San Diego", "CA", "92103", 32.7470, -117.1660, 2),
    ("San Francisco", "CA", "94110", 37.7490, -122.4150, 2), ("Oakland", "CA", "94612", 37.8080, -122.2700, 1),
    ("San Jose", "CA", "95112", 37.3530, -121.8850, 1), ("Sacramento", "CA", "95816", 38.5720, -121.4720, 1),
    ("Seattle", "WA", "98122", 47.6100, -122.3050, 2), ("Portland", "OR", "97214", 45.5150, -122.6430, 1),
    ("Phoenix", "AZ", "85006", 33.4650, -112.0480, 2), ("Las Vegas", "NV", "89104", 36.1640, -115.1270, 1),
]

FIRST = ["Aaliyah", "Andre", "Beatriz", "Caleb", "Carmen", "Darius", "Elena", "Emeka", "Fatima", "Gabriel",
         "Grace", "Hector", "Hannah", "Isaac", "Jasmine", "Jamal", "Keiko", "Kevin", "Lucia", "Liam", "Maya",
         "Marcus", "Nadia", "Nathan", "Olivia", "Omar", "Priya", "Pedro", "Quinn", "Rachel", "Rafael", "Sofia",
         "Samuel", "Tanya", "Tomas", "Uma", "Victor", "Wendy", "Xavier", "Yusuf", "Zoe", "Diego", "Mei",
         "Connor", "Leah", "Mateo", "Imani", "Ryan", "Ana", "Jordan", "Kiara", "Ethan", "Rosa", "Malik",
         "Hailey", "Arjun", "Sara", "Tyler", "Noor", "Brandon", "Ingrid", "Luis", "Chloe", "Kwame", "Erin",
         "Javier", "Megan", "Hiroshi", "Danielle"]
LAST = ["Abara", "Bennett", "Castillo", "Dimitrov", "Esposito", "Fischer", "Garcia", "Hoang", "Ibrahim",
        "Jensen", "Kowalski", "Lopez", "Mahmoud", "Nguyen", "Oyelaran", "Patel", "Quintero", "Ramirez",
        "Schmidt", "Tanaka", "Underwood", "Vasquez", "Washington", "Xu", "Yamamoto", "Zielinski", "Brooks",
        "Coleman", "Diaz", "Edwards", "Flores", "Gupta", "Harris", "Iverson", "Johnson", "Kim", "Lee",
        "Martinez", "Novak", "O'Brien", "Park", "Reyes", "Sullivan", "Thompson", "Rivera", "Walker", "Young",
        "Murphy", "Chavez", "Ali", "Foster", "Grant", "Hughes", "Ortiz", "Price", "Santos", "Turner", "Ward"]

# The original six technicians, kept so the README examples and tests still describe the same people.
ORIGINAL = [
    ("T-01", "Alice Moreno", "Chicago", "IL", "60601", 41.8858, -87.6181, ["NETWORKING", "SERVERS"],
     ["cable tester", "console cable kit", "diagnostic laptop", "multimeter"],
     ["Cisco CCNA", "CompTIA Network+", "CompTIA Server+"]),
    ("T-02", "Bob Singh", "Milwaukee", "WI", "53202", 43.0450, -87.9000, ["POS", "PRINTERS_PERIPHERALS"],
     ["printer repair kit", "diagnostic laptop", "multimeter"], ["POS vendor certification", "CompTIA A+"]),
    ("T-03", "Chen Wu", "Dallas", "TX", "75201", 32.7870, -96.7990, ["NETWORKING", "POS", "WORKSTATIONS"],
     ["cable tester", "diagnostic laptop", "multimeter", "console cable kit"],
     ["CompTIA Network+", "CompTIA A+", "POS vendor certification"]),
    ("T-04", "Dana Okafor", "Atlanta", "GA", "30303", 33.7530, -84.3900,
     ["WORKSTATIONS", "TELEPHONY", "SECURITY_SYSTEMS"],
     ["diagnostic laptop", "camera tester", "wire toner", "punch-down tool", "multimeter"],
     ["CompTIA A+", "VoIP certification", "Alarm/CCTV license"]),
    ("T-05", "Evan Brooks", "Chicago", "IL", "60607", 41.8740, -87.6500,
     ["WORKSTATIONS", "PRINTERS_PERIPHERALS", "TELEPHONY"],
     ["printer repair kit", "diagnostic laptop", "wire toner", "punch-down tool"],
     ["CompTIA A+", "VoIP certification"]),
    ("T-06", "Farah Haddad", "Dallas", "TX", "75202", 32.7800, -96.8000,
     ["SERVERS", "NETWORKING", "SECURITY_SYSTEMS"],
     ["cable tester", "console cable kit", "diagnostic laptop", "camera tester", "multimeter"],
     ["Cisco CCNA", "CompTIA Server+", "CompTIA Security+"]),
]


def miles(a_lat, a_lon, b_lat, b_lon):
    r = math.radians
    d_lat, d_lon = r(b_lat - a_lat), r(b_lon - a_lon)
    h = math.sin(d_lat / 2) ** 2 + math.cos(r(a_lat)) * math.cos(r(b_lat)) * math.sin(d_lon / 2) ** 2
    return 3958.8 * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h))


def nearest_warehouse(lat, lon):
    return min(WAREHOUSES, key=lambda w: miles(lat, lon, w[5], w[6]))[0]


def ordered_unique(items):
    out = []
    for i in items:
        if i not in out:
            out.append(i)
    return out


def van_stock(specialties):
    stock = {}
    for s in specialties:
        for sku, qty in PROFILE[s]["van"].items():
            # some variation: a technician may be running low or carry a little extra
            q = max(0, qty + rng.choice([-1, 0, 0, 0, 1]) * max(1, qty // 4))
            stock[sku] = max(stock.get(sku, 0), q)
    return {k: v for k, v in sorted(stock.items())}


def make_tech(tid, name, city, state, zip_, lat, lon, specialties, tools=None, skills=None):
    if tools is None:
        tools = [t for s in specialties for t in PROFILE[s]["tools"]]
        if rng.random() < 0.5:
            tools.append(rng.choice(EXTRA_TOOLS))
    if skills is None:
        skills = []
        for s in specialties:
            prof = PROFILE[s]["skills"]
            skills.append(prof[0])
            if len(prof) > 1 and rng.random() < 0.6:
                skills.append(prof[1])
        if rng.random() < 0.45:
            skills.append(rng.choice(EXTRA_SKILLS))
    return {
        "id": tid, "name": name, "homeCity": city, "homeState": state, "homeZip": zip_,
        "region": region_of(state), "latitude": lat, "longitude": lon,
        "warehouseId": nearest_warehouse(lat, lon),
        "specialties": ordered_unique(specialties), "tools": ordered_unique(tools),
        "skills": ordered_unique(skills),
    }


def main():
    technicians = [make_tech(*o) for o in ORIGINAL]
    used_names = {t["name"] for t in technicians}

    # Spread specialties evenly: cycle through a shuffled deck so every specialty appears often.
    deck = []
    def next_specialty(exclude):
        nonlocal deck
        for _ in range(50):
            if not deck:
                deck = SPECIALTIES[:]
                rng.shuffle(deck)
            s = deck.pop()
            if s not in exclude:
                return s
        return rng.choice([s for s in SPECIALTIES if s not in exclude])

    n = 7
    for city, state, zip_, lat, lon, count in TECH_HOMES:
        for _ in range(count):
            while True:
                name = rng.choice(FIRST) + " " + rng.choice(LAST)
                if name not in used_names:
                    used_names.add(name)
                    break
            k = rng.choices([1, 2, 3], weights=[2, 5, 3])[0]
            specs = []
            for _ in range(k):
                specs.append(next_specialty(specs))
            # small offset so technicians in one city are not on the same point
            jlat = round(lat + rng.uniform(-0.04, 0.04), 4)
            jlon = round(lon + rng.uniform(-0.05, 0.05), 4)
            technicians.append(make_tech("T-%02d" % n, name, city, state, zip_, jlat, jlon, specs))
            n += 1

    # Make sure every region has at least two technicians for every specialty.
    for region in sorted({t["region"] for t in technicians}):
        in_region = [t for t in technicians if t["region"] == region and int(t["id"][2:]) > 6]
        for s in SPECIALTIES:
            have = [t for t in technicians if t["region"] == region and s in t["specialties"]]
            candidates = [t for t in in_region if s not in t["specialties"] and len(t["specialties"]) < 3]
            rng.shuffle(candidates)
            while len(have) < 2 and candidates:
                t = candidates.pop()
                t["specialties"].append(s)
                t["tools"] = ordered_unique(t["tools"] + PROFILE[s]["tools"])
                t["skills"] = ordered_unique(t["skills"] + PROFILE[s]["skills"][:1])
                have.append(t)

    # Make sure every location has a specialist for every specialty within MAX_GAP miles. If not, a nearby
    # technician with room (fewer than MAX_SPECIALTIES) learns it; if nobody nearby has room, hire one.
    MAX_GAP, MAX_SPECIALTIES = 200, 4
    for l in LOCATIONS:
        dist = lambda t: miles(l[6], l[7], t["latitude"], t["longitude"])
        for s in SPECIALTIES:
            if min(dist(t) for t in technicians if s in t["specialties"]) <= MAX_GAP:
                continue
            pool = sorted((t for t in technicians if int(t["id"][2:]) > 6 and s not in t["specialties"]
                           and len(t["specialties"]) < MAX_SPECIALTIES and dist(t) <= MAX_GAP),
                          key=lambda t: (len(t["specialties"]), dist(t)))
            if pool:
                t = pool[0]
                t["specialties"].append(s)
                t["tools"] = ordered_unique(t["tools"] + PROFILE[s]["tools"])
                t["skills"] = ordered_unique(t["skills"] + PROFILE[s]["skills"][:1])
            else:
                while True:
                    name = rng.choice(FIRST) + " " + rng.choice(LAST)
                    if name not in used_names:
                        used_names.add(name)
                        break
                specs = [s, next_specialty([s])]
                technicians.append(make_tech("T-%02d" % n, name, l[3], l[4], l[5],
                                             round(l[6] + rng.uniform(-0.08, 0.08), 4),
                                             round(l[7] + rng.uniform(-0.08, 0.08), 4), specs))
                n += 1

    # starting stock
    stock = {}
    for w in WAREHOUSES:
        stock[w[0]] = {sku: rng.randint(lo, hi) for sku, (lo, hi) in sorted(WAREHOUSE_STOCK.items())}
    for (wid, sku), qty in LOW_STOCK_DEMO.items():
        stock[wid][sku] = qty
    for t in technicians:
        stock[t["id"]] = van_stock(t["specialties"])

    warehouses = [{"id": w[0], "name": w[1], "city": w[2], "state": w[3], "zip": w[4], "region": region_of(w[3]),
                   "latitude": w[5], "longitude": w[6]} for w in WAREHOUSES]
    locations = [{"id": l[0], "name": l[1], "address": l[2], "city": l[3], "state": l[4], "zip": l[5],
                  "region": region_of(l[4]), "latitude": l[6], "longitude": l[7]} for l in LOCATIONS]

    def js_list(name, rows):
        body = ",\n".join("        " + json.dumps(r, ensure_ascii=False) for r in rows)
        return "    " + name + ": [\n" + body + "\n    ]"

    stock_lines = ",\n".join("        " + json.dumps(k) + ": " + json.dumps(v) for k, v in stock.items())
    text = (
        "/*\n"
        " * Demo data: warehouses, locations, technicians, and starting inventory.\n"
        " * GENERATED by data-tools/generate_seed_data.py. Edit that script and run it again, or edit this\n"
        " * file by hand. After changing it, use Admin > Reset demo data in the rep view to load it.\n"
        " * " + "%d locations, %d technicians, %d warehouses." % (len(locations), len(technicians), len(warehouses)) + "\n"
        " */\n"
        "(function () {\n"
        "    \"use strict\";\n"
        "    const DA = (window.DA = window.DA || {});\n"
        "    DA.SEED_DATA = Object.freeze({\n"
        + js_list("warehouses", warehouses) + ",\n"
        + js_list("locations", locations) + ",\n"
        + js_list("technicians", technicians) + ",\n"
        "    /** On-hand quantities by stock location: warehouse ID or technician ID (the technician's van). */\n"
        "    stock: {\n" + stock_lines + "\n    }\n"
        "    });\n"
        "})();\n"
    )
    OUT.write_text(text, encoding="utf-8")

    # coverage report
    worst = []
    for l in locations:
        for s in SPECIALTIES:
            d = min(miles(l["latitude"], l["longitude"], t["latitude"], t["longitude"])
                    for t in technicians if s in t["specialties"])
            worst.append((round(d), l["id"], s))
    worst.sort(reverse=True)
    print("wrote", OUT, "-", len(locations), "locations,", len(technicians), "technicians")
    print("farthest nearest-specialist (miles, location, specialty):", worst[:8])
    print("median:", worst[len(worst) // 2][0])


if __name__ == "__main__":
    main()
