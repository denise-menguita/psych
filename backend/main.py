### BACKEND API (FastAPI) ###
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import re
import time
import random
### ML IMPORTS ###
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

app = FastAPI()

# Allow your frontend to call the API
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ---------- Trigger dictionary ----------
TRIGGERS = {
    "safety": {
        "patterns": [
            (r"\b(can't breathe|cant breathe|panic|panicking|freaking out)\b", 5),
            (r"\b(too much|overwhelming|stop|pause|i want to leave|i need to leave)\b", 4),
            (r"\b(shaking|trembling|heart racing|dizzy|nauseous)\b", 3),
        ],
    },
    "evaluation_fear": {
        "patterns": [
            (r"\b(judge|judging|staring|watching|embarrassed|awkward)\b", 2),
            (r"\b(what will they think|people think|everyone thinks|laugh at me|make fun of me)\b", 4),
            (r"\b(they're looking at me|they are looking at me)\b", 4),
        ],
    },
    "avoidance": {
        "patterns": [
            (r"\b(i didn't tell|i never told|i kept it to myself|i hid it)\b", 4),
            (r"\b(i avoided|i try to avoid|i stayed quiet|i didn’t speak)\b", 4),
            (r"\b(i don't want to talk|i can't say it)\b", 4),
        ],
    },
    "somatic": {
        "patterns": [
            (r"\b(shaking|sweating|blushing|heart racing|tight chest)\b", 4),
            (r"\b(nervous|anxious)\b", 2),
        ],
    },
    "default": {
        "patterns": [],
    }
}

CONFIDENCE_THRESHOLD = 3

# ---------- GREETING RESPONSES ----------
GREETINGS = [
    (r"^\s*(hi|hello|hey)(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$",    # greeting by user
     ["Hi!", "Hey!", "Hello!"]),                                                    # response by AI

    (r"^\s*good\s+morning(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$",
     ["Good morning!", "Morning!"]),

    (r"^\s*good\s+afternoon(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$",
     ["Good afternoon!"]),

    (r"^\s*good\s+evening(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$",
     ["Good evening!"]),
]

# ---------- Questions for AI to ask ----------
QUESTIONS = [
    # general follow-ups
    {"id": "follow_1", "tags": ["followup"], "text": "Can you tell us more about that part?"},
    {"id": "follow_2", "tags": ["followup"], "text": "What happened after that?"},
    {"id": "follow_3", "tags": ["followup"], "text": "What was going through your mind in that moment?"},
    {"id": "follow_4", "tags": ["followup"], "text": "How did you feel when that happened?"},

    # social evaluation / embarrassment
    {"id": "eval_1", "tags": ["evaluation_fear"], "text": "What did you think people were thinking about you?"},
    {"id": "eval_2", "tags": ["evaluation_fear"], "text": "What reaction were you most worried about?"},
    {"id": "eval_3", "tags": ["evaluation_fear"], "text": "What felt most awkward in that moment?"},

    # avoidance / staying quiet
    {"id": "avoid_1", "tags": ["avoidance"], "text": "Was there a moment you wanted to speak but held back?"},
    {"id": "avoid_2", "tags": ["avoidance"], "text": "What made it feel risky to say it out loud?"},
    {"id": "avoid_3", "tags": ["avoidance"], "text": "What did staying quiet help with in the short term?"},

    # body / nerves
    {"id": "body_1", "tags": ["somatic"], "text": "What did you notice in your body when you got anxious?"},
    {"id": "body_2", "tags": ["somatic"], "text": "Did your nerves peak at a certain point?"},
    {"id": "body_3", "tags": ["somatic"], "text": "What did the anxiety feel like physically?"},

    # reflection
    {"id": "ref_1", "tags": ["reflection"], "text": "What helped you get through it?"},
    {"id": "ref_2", "tags": ["reflection"], "text": "Looking back, what are you proud of?"},
    {"id": "ref_3", "tags": ["reflection"], "text": "What would you want others to understand about that experience?"},

    {"id": "hes_1", "tags": ["hesitation"], "text": "Take your time. Which part is hardest to talk about?"},
    {"id": "hes_2", "tags": ["hesitation"], "text": "If you’re not sure where to start, what’s the first thing that comes to mind?"},
    {"id": "hes_3", "tags": ["hesitation"], "text": "What detail feels most important to mention?"},
]

FILLERS = ["um", "uh", "like", "you know", "kind of", "sort of", "i mean"]

# TF-IDF SETUP
ML_TEXTS = [q["text"] for q in QUESTIONS]

vectorizer = TfidfVectorizer(
    lowercase=True,
    stop_words="english",
    ngram_range=(1, 2)
)
question_matrix = vectorizer.fit_transform(ML_TEXTS)

def pick_ml_question(query_text: str) -> dict:
    qv = vectorizer.transform([query_text])
    sims = cosine_similarity(qv, question_matrix)[0]
    best_idx = int(sims.argmax())
    return QUESTIONS[best_idx]

class AnalyzeRequest(BaseModel):
    session_id: str | None = None
    time_sec: float = 0.0
    utterance: str
    gap_sec: float | None = None #gap between what was last said and what is being said
    recent_context: str | None = None

class AnalyzeResponse(BaseModel):
    category: str
    score: int
    question: str
    time_sec: float

def score_category(text: str, patterns: list[tuple[str,int]]) -> int:
    score = 0
    for pattern, weight in patterns:
        if re.search(pattern, text, flags=re.IGNORECASE):
            score += weight
    return score

def filler_count(text: str) -> int:
    t = text.lower()
    return sum(t.count(f) for f in FILLERS)

def match_greeting_response(text: str) -> str | None:
    t = (text or "").strip().lower()
    for pattern, replies in GREETINGS:
        if re.match(pattern, t, flags=re.IGNORECASE):
            return random.choice(replies)
    return None

def detect_category(text: str) -> tuple[str, int]:
    # safety first
    safety_score = score_category(text, TRIGGERS["safety"]["patterns"])
    if safety_score >= CONFIDENCE_THRESHOLD:
        return "safety", safety_score

    best_cat = "default"
    best_score = 0
    for cat in ["evaluation_fear", "avoidance", "somatic"]:
        s = score_category(text, TRIGGERS[cat]["patterns"])
        if s > best_score:
            best_cat, best_score = cat, s

    if best_score < CONFIDENCE_THRESHOLD:
        return "default", best_score
    return best_cat, best_score

@app.get("/health")
def health():
    return {"ok": True, "ts": time.time()}

@app.post("/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest):
    utter = (req.utterance or "").strip()

    # --- Greeting shortcut ---
    greet = match_greeting_response(utter)
    if greet:
        return AnalyzeResponse(
            category="greeting",
            score=0,
            question=greet,
            time_sec=req.time_sec
        )

    # Hesitation heuristic (voice-ish cues via transcript + pause gap)
    gap = req.gap_sec or 0.0
    fills = filler_count(utter)
    very_short = len(utter.split()) <= 3

    # If the user seems stuck, force a hesitation-style prompt (not ML)
    if gap >= 2.5 or fills >= 2 or very_short:
        hes_q = random.choice([q["text"] for q in QUESTIONS if "hesitation" in q["tags"]])
        return AnalyzeResponse(
            category="hesitation",
            score=0,
            question=hes_q,
            time_sec=req.time_sec
        )

    # Create an ML query from recent context + current utterance
    context = (req.recent_context or "").strip()
    utter = (req.utterance or "").strip()

    scenario_hint = "exam recovery, study, grades, pressure, disappointment"
    ml_query = f"{scenario_hint} {context} {utter}".strip()

    picked = pick_ml_question(ml_query)

    return AnalyzeResponse(
        category="ml_retrieval",
        score=0,
        question=picked["text"],
        time_sec=req.time_sec
    )