"""Authenticated, fixed-origin proxy for NOAA's GEOID18 service."""
import json
import math
from urllib.parse import urlencode
from urllib.request import urlopen

from django.contrib.auth.decorators import login_required
from django.http import JsonResponse
from django.views.decorators.http import require_GET


@login_required
@require_GET
def lookup_view(request):
    try:
        lat = float(request.GET['lat'])
        lon = float(request.GET['lon'])
        if not math.isfinite(lat) or not math.isfinite(lon) or abs(lat) > 90 or abs(lon) > 180:
            raise ValueError('Invalid coordinates')
    except (KeyError, TypeError, ValueError):
        return JsonResponse({'error': 'Valid latitude and longitude are required.'}, status=400)
    url = 'https://geodesy.noaa.gov/api/geoid/ght?' + urlencode({'lat': lat, 'lon': lon, 'model': 14})
    try:
        with urlopen(url, timeout=15) as response:
            data = json.loads(response.read(65537))
        height = float(data['geoidHeight'])
        if not math.isfinite(height) or abs(height) > 200 or data.get('geoidModel', '').upper() != 'GEOID18':
            raise ValueError('Invalid geoid response')
    except Exception:
        return JsonResponse({'error': 'NOAA GEOID18 is unavailable or does not cover this location.'}, status=502)
    return JsonResponse({'model': 'GEOID18', 'geoidHeight': height, 'latitude': lat, 'longitude': lon})
