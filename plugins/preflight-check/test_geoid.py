"""Exercise the NOAA proxy without making external requests."""
import importlib.util
import io
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from django.conf import settings
if not settings.configured:
    settings.configure(DEFAULT_CHARSET='utf-8', LOGIN_URL='/login/')
from django.test import RequestFactory
from django.urls import re_path
from urllib.parse import urlparse

spec = importlib.util.spec_from_file_location('preflight_geoid', Path(__file__).with_name('geoid.py'))
geoid = importlib.util.module_from_spec(spec)
spec.loader.exec_module(geoid)


class User:
    is_authenticated = True


class GeoidViewTest(unittest.TestCase):
    def request(self, params):
        request = RequestFactory().get('/plugins/preflight-check/geoid/', params)
        request.user = User()
        return request

    def test_lookup_route_matches_with_query_string(self):
        request = self.request({'lat': '35', 'lon': '-106'})
        route = re_path(r'^/plugins/preflight-check/geoid/$', geoid.lookup_view)
        self.assertIsNotNone(route.resolve(urlparse(request.get_full_path()).path))

    @patch.object(geoid, 'urlopen')
    def test_noaa_success_and_fixed_origin(self, urlopen):
        urlopen.return_value.__enter__.return_value = io.BytesIO(b'{"geoidModel":"GEOID18","geoidHeight":-21.055}')
        response = geoid.lookup_view(self.request({'lat': '35', 'lon': '-106'}))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(json.loads(response.content)['geoidHeight'], -21.055)
        self.assertTrue(urlopen.call_args.args[0].startswith('https://geodesy.noaa.gov/api/geoid/ght?'))
        self.assertIn('model=14', urlopen.call_args.args[0])

    @patch.object(geoid, 'urlopen')
    def test_invalid_inputs_and_noaa_response(self, urlopen):
        self.assertEqual(geoid.lookup_view(self.request({'lat': 'nan', 'lon': '0'})).status_code, 400)
        urlopen.assert_not_called()
        urlopen.return_value.__enter__.return_value = io.BytesIO(b'{"geoidModel":"GEOID18","geoidHeight":9999}')
        self.assertEqual(geoid.lookup_view(self.request({'lat': '35', 'lon': '-106'})).status_code, 502)


if __name__ == '__main__':
    unittest.main()
