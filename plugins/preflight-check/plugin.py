from app.plugins import PluginBase


class Plugin(PluginBase):
    def requires_restart(self):
        # Python modules may remain cached after a plugin is replaced.
        return True

    def include_js_files(self):
        return ['build/preflight.js']

    def app_mount_points(self):
        from app.plugins import MountPoint
        from .geoid import lookup_view
        return [MountPoint(r'geoid/$', lookup_view)]
