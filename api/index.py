from pathlib import Path
from datetime import date, datetime, timedelta, timezone
from typing import Literal
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pycomcigan import TimeTable, get_school_code
import requests
import re

ROOT_DIR = Path(__file__).resolve().parent.parent

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/")
def serve_index():
    return FileResponse(ROOT_DIR / "index.html")

@app.get("/manifest.json")
def serve_manifest():
    return FileResponse(ROOT_DIR / "manifest.json")

def format_teacher_name(name: str) -> str:
    if not name:
        return ""
    name = name.strip()
    if len(name) == 2 and not name.endswith("*"):
        return name + "*"
    return name


KOREA_TIME = timezone(timedelta(hours=9))


def week_monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def fetch_school_timetable(school_name: str, school_code: int, week_num: int):
    # pycomcigan의 week_num은 컴시간 일자 선택의 0, 1에 대응한다.
    if school_code > 0:
        return TimeTable(school_name=school_name, school_code=school_code, week_num=week_num)
    return TimeTable(school_name=school_name, week_num=week_num)


def serialize_class_timetable(tt, grade: int, class_num: int):
    class_schedule = tt.timetable[grade][class_num]
    week_data = []
    for day in range(1, 6):
        day_list = []
        try:
            day_periods = class_schedule[day]
            for item in day_periods:
                raw_sub = (getattr(item, 'subject', None) or "").strip()
                teacher_text = format_teacher_name(getattr(item, 'teacher', ''))
                is_changed = bool(getattr(item, 'replaced', False))
                original_info = None
                if is_changed and getattr(item, 'original', None):
                    orig = item.original
                    original_info = {
                        "period": getattr(orig, 'period', 0),
                        "subject": (getattr(orig, 'subject', None) or "").strip(),
                        "teacher": format_teacher_name(getattr(orig, 'teacher', ''))
                    }
                day_list.append({
                    "period": getattr(item, 'period', 0),
                    "subject": raw_sub or "수업 없음",
                    "teacher": teacher_text,
                    "changed": is_changed,
                    "original": original_info
                })
        except (KeyError, IndexError):
            pass
        week_data.append(day_list)
    return week_data

@app.get("/api/search-school")
def search_school(name: str = Query(..., min_length=2)):
    try:
        search_kw = name.strip()
        schools = get_school_code(search_kw)
        
        # 💡 [보강] "부산신정고"처럼 지역명을 붙여 검색한 경우 지역명 분리 후 재시도
        if not schools:
            regions = ["서울", "부산", "대구", "인천", "광주", "대전", "울산", "세종", "경기", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"]
            clean_name = search_kw
            for r in regions:
                if clean_name.startswith(r) and len(clean_name) > len(r) + 1:
                    clean_name = clean_name[len(r):].strip()
                    break
            if clean_name != search_kw:
                schools = get_school_code(clean_name)
                search_kw = clean_name

        comcigan_list = []
        for s in schools:
            comcigan_list.append({
                "localCode": str(s[0]),    # 💡 지역 코드 (동명 학교 구분용)
                "region": str(s[1]),       # 지역명
                "name": str(s[2]),         # 학교명
                "comciganCode": str(s[3])  # 학교 코드
            })

        # 나이스(NEIS) 학교 검색
        neis_list = []
        try:
            neis_url = f"https://open.neis.go.kr/hub/schoolInfo?Type=json&SCHUL_NM={search_kw}"
            neis_res = requests.get(neis_url, timeout=5).json()
            if "schoolInfo" in neis_res:
                for row in neis_res["schoolInfo"][1]["row"]:
                    neis_list.append({
                        "name": row.get("SCHUL_NM", ""),
                        "officeName": row.get("ATPT_OFCDC_SC_NM", ""),
                        "location": row.get("LCTN_SC_NM", ""),
                        "officeCode": row.get("ATPT_OFCDC_SC_CODE", ""),
                        "schoolCode": row.get("SD_SCHUL_CODE", "")
                    })
        except Exception:
            pass

        # 💡 [핵심] 동명 학교(신정고 등)인 경우 '지역'까지 비교하여 올바른 교육청/학교 코드 매칭
        result_list = []
        for s in comcigan_list:
            matched_neis = {}
            for n in neis_list:
                name_match = (s["name"] in n["name"] or n["name"] in s["name"])
                region_match = (s["region"] in n["location"] or s["region"] in n["officeName"])
                if name_match and region_match:
                    matched_neis = n
                    break
            
            # 지역 대조 실패 시 이름만으로 폴백
            if not matched_neis:
                for n in neis_list:
                    if s["name"] in n["name"] or n["name"] in s["name"]:
                        matched_neis = n
                        break
            
            result_list.append({
                "localCode": s["localCode"],
                "name": s["name"],
                "region": s["region"],
                "comciganCode": s["comciganCode"],
                "officeCode": matched_neis.get("officeCode", ""),
                "schoolCode": matched_neis.get("schoolCode", "")
            })

        return {"list": result_list}
    except Exception as e:
        return {"error": str(e), "list": []}

@app.get("/api/timetable")
def get_timetable(
    schoolName: str = Query(""),
    comciganCode: str = Query(""),
    localCode: str = Query(""),
    grade: int = Query(...),
    classNum: int = Query(...)
):
    target = schoolName.strip()
    if not target:
        return {"error": "학교 정보가 없습니다.", "data": []}

    sc_code = int(comciganCode) if comciganCode and comciganCode.isdigit() else 0

    try:
        # pycomcigan 1.5.0+ / 최신 컴시간에서는 row[0](localCode)가 요청마다 동적으로 바뀌는
        # 열 계산용 값으로 쓰이므로, 고유 학교 식별에는 school_code만 전달한다.
        tt = fetch_school_timetable(target, sc_code, 0)
    except Exception as e:
        return {"error": str(e), "data": []}

    try:
        return {"source": "live", "data": serialize_class_timetable(tt, grade, classNum)}
    except (KeyError, IndexError):
        return {"error": "해당 학년/반의 시간표를 찾을 수 없습니다.", "data": []}
    except Exception as e:
        return {"error": str(e), "data": []}


@app.get("/api/timetable/week")
def get_timetable_week(
    schoolName: str = Query(""),
    comciganCode: str = Query(""),
    grade: int = Query(..., ge=1),
    classNum: int = Query(..., ge=1),
    week: Literal["current", "next"] = Query(...)
):
    """달력 주차에 맞는 응답만 반환한다."""
    monday = week_monday(datetime.now(KOREA_TIME).date())
    target = monday + timedelta(days=7 if week == "next" else 0)
    result = {"week": week, "weekStart": target.isoformat(), "data": []}
    if not schoolName.strip():
        return {**result, "error": "학교 정보가 없습니다."}

    code = int(comciganCode) if comciganCode.isdigit() else 0
    # 주말에는 컴시간의 기본 주차가 다음 주로 넘어갈 수 있다.
    # 응답 시작일을 확인하고, 다음 주 요청에는 기본 주차도 확인한다.
    indices = (0,) if week == "current" else (1, 0)
    fetch_failed = False
    class_missing = False
    for index in indices:
        try:
            tt = fetch_school_timetable(schoolName.strip(), code, index)
            response_start = date.fromisoformat(str(tt.start_date)[:10])
            if week_monday(response_start) != target:
                continue
            data = serialize_class_timetable(tt, grade, classNum)
            return {**result, "source": "live", "data": data}
        except (KeyError, IndexError):
            class_missing = True
        except Exception:
            fetch_failed = True

    if class_missing:
        return {**result, "error": "해당 학년/반의 시간표를 찾을 수 없습니다."}
    message = ("시간표를 불러오지 못했습니다." if fetch_failed
               else "해당 주 시간표가 아직 제공되지 않습니다.")
    return {**result, "error": message}

@app.get("/api/meal")
def get_meal(
    officeCode: str = Query(""),
    schoolCode: str = Query(""),
    schoolName: str = Query(""),
    ymd: str = Query("")
):
    if not ymd:
        return {"data": {"dishes": [], "calorie": ""}}

    if (not officeCode or not schoolCode) and schoolName:
        try:
            s_url = f"https://open.neis.go.kr/hub/schoolInfo?Type=json&SCHUL_NM={schoolName.strip()}"
            s_res = requests.get(s_url, timeout=5).json()
            if "schoolInfo" in s_res:
                row = s_res["schoolInfo"][1]["row"][0]
                officeCode = row["ATPT_OFCDC_SC_CODE"]
                schoolCode = row["SD_SCHUL_CODE"]
        except Exception:
            pass

    if not officeCode or not schoolCode:
        return {"data": {"dishes": [], "calorie": ""}}

    try:
        url = f"https://open.neis.go.kr/hub/mealServiceDietInfo?Type=json&ATPT_OFCDC_SC_CODE={officeCode}&SD_SCHUL_CODE={schoolCode}&MLSV_YMD={ymd}"
        res = requests.get(url, timeout=5).json()

        if "mealServiceDietInfo" in res:
            row = res["mealServiceDietInfo"][1]["row"][0]
            raw_dish = row.get("DDISH_NM", "")
            cleaned_dishes = [d.strip() for d in re.sub(r"[0-9*.<br/>\(\)]", "", raw_dish).split() if d.strip()]
            return {
                "source": "live",
                "data": {
                    "dishes": cleaned_dishes,
                    "calorie": row.get("CAL_INFO", "")
                }
            }
        return {"data": {"dishes": [], "calorie": ""}}
    except Exception:
        return {"error": "급식 불러오기 실패", "data": {"dishes": [], "calorie": ""}}
