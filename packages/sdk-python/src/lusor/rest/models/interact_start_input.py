from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar
from uuid import UUID

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.interact_format_type_0 import InteractFormatType0
from ..models.interact_start_format_type_1 import InteractStartFormatType1
from ..models.read_mode import ReadMode
from ..models.skill_language import SkillLanguage
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.direct_fill_ref import DirectFillRef
    from ..models.direct_fill_selector import DirectFillSelector
    from ..models.direct_key import DirectKey
    from ..models.direct_key_code import DirectKeyCode
    from ..models.direct_open_app import DirectOpenApp
    from ..models.direct_open_url import DirectOpenUrl
    from ..models.direct_plain_action import DirectPlainAction
    from ..models.direct_set_clipboard import DirectSetClipboard
    from ..models.direct_stop_app import DirectStopApp
    from ..models.direct_swipe import DirectSwipe
    from ..models.direct_tap import DirectTap
    from ..models.direct_tap_desc import DirectTapDesc
    from ..models.direct_tap_ref import DirectTapRef
    from ..models.direct_tap_res import DirectTapRes
    from ..models.direct_tap_text import DirectTapText
    from ..models.direct_type_text import DirectTypeText
    from ..models.direct_wait import DirectWait
    from ..models.scrape_json_format import ScrapeJsonFormat
    from ..models.scrape_screenshot_format import ScrapeScreenshotFormat


T = TypeVar("T", bound="InteractStartInput")


@_attrs_define
class InteractStartInput:
    """An address, and at most one of `prompt`, `code` and `direct`. With
    none the request is a scrape and takes scrape's options, `app` and
    `maxScreens` included, and `haltOnInterruption` is a
    `400 bad_request`; with one, `app` and `maxScreens` are a
    `400 bad_request`. Without them `read: tree` is a `400 bad_request`,
    as on scrape; with `prompt` or `code`, or `direct` with `url`, the
    address is not opened and the task fails, saying why. `direct` may
    leave out `url` and run on the screen the phone shows.

        Attributes:
            url (str | Unset): The address to open, as `POST /v1/scrape` takes it: `app://<app>/<path>`,
                or on an Android phone an `http://` or `https://` address, opened
                in Chrome. Required unless `direct` is sent; without it `direct`
                runs on the screen the phone shows. `app://clipboard`,
                `app://notifications` and `app://notifications/<app>` are taken
                only with none of `prompt`, `code` and `direct`, as a scrape.
            app (str | Unset): Only without `prompt`, `code` or `direct`, as `POST /v1/scrape`
                takes it: the app that opens a web address, named as an `app://`
                host is (`firefox`, `amazon`, or a raw package id). Defaults to
                Chrome. With one of them it is a `400 bad_request` and nothing
                runs: the address opens in Chrome, or in its `app://` app.
            prompt (str | Unset): The instruction for the screen the address reaches, in plain words.
            code (str | Unset): JavaScript for the screen the address reaches, with access to the
                flat `phone` handle (`phone.snapshot()`, `phone.screenshot()`,
                `phone.tap(target)`, `phone.longTap(target)`,
                `phone.type(target, text)`, `phone.press(key, target?)`,
                `phone.back()`, `phone.home()`, `phone.scroll(direction)`,
                `phone.swipe(from, to)`, `phone.open(target, opts?)`,
                `phone.wait(msOrTarget, opts?)`, `phone.text(target)`,
                `phone.visible(target)`, `phone.count(target)`, plus
                `phone.clipboard`, `phone.notifications`, and `phone.files`).
                Targets pass directly as `"e4"`, `{ ref, seq? }`,
                `{ text | desc | id | res, index? }`, `{ describe }`, or `{ x, y }`.
            direct (DirectFillRef | DirectFillSelector | DirectKey | DirectKeyCode | DirectOpenApp | DirectOpenUrl |
                DirectPlainAction | DirectSetClipboard | DirectStopApp | DirectSwipe | DirectTap | DirectTapDesc | DirectTapRef
                | DirectTapRes | DirectTapText | DirectTypeText | DirectWait | list[DirectFillRef | DirectFillSelector |
                DirectKey | DirectKeyCode | DirectOpenApp | DirectOpenUrl | DirectPlainAction | DirectSetClipboard |
                DirectStopApp | DirectSwipe | DirectTap | DirectTapDesc | DirectTapRef | DirectTapRes | DirectTapText |
                DirectTypeText | DirectWait] | Unset): One phone action, or a list of 1 to 100 actions run in order. They
                run with no model and no script runner, and a failed action ends the
                turn: the actions after it do not run. Coordinates are in the units
                `state` reports.
            read (ReadMode | Unset): How the call reads the phone's screen, separate from what comes back.
                `hybrid` reads the phone's accessibility tree and checks it against
                the screen picture, which finds what the tree misses. `tree` reads
                the accessibility tree with no model: only as good as the app's tree,
                and slower on an iPhone. `screen` (beta) reads the screen picture
                alone: faster and cheaper, but it cannot see rows or labels the
                picture does not show. Without it the call reads `hybrid`, the
                default. Scrape and crawl have the screen picture judge where each
                page ends, so they take `hybrid` or `screen`; `tree` there is a
                `400 bad_request`. It applies to this call or turn only.
            skill_language (SkillLanguage | Unset): Language for built-in app skills loaded on this run or turn (`en` or
                `ko`). Case-insensitive BCP-47 tags whose primary subtag is `en` or `ko`
                (such as `en-US`, `ko-KR`, or `ko_KR`) are normalized to `en` or `ko`.
                Omitted on a new run defaults to `en`; omitted on a continuation turn
                inherits the session's persisted skill language.
            formats (list[InteractFormatType0 | InteractStartFormatType1 | ScrapeJsonFormat | ScrapeScreenshotFormat] |
                Unset): Scrape's formats for the screen the turn ends on, returned as
                `data` once the turn completes. Without `prompt` or `code`, what
                the scrape returns. Bare `json` is taken only by
                `app://clipboard` and `app://notifications[/<app>]` with no
                steps, and returns their fixed object; fields read off a screen
                take `{type: "json", schema}`.
            max_screens (int | Unset): Only without `prompt`, `code` or `direct`, as `POST /v1/scrape` takes it.
            device (str | Unset): The id of the phone to run on. Pass it when the workspace has
                more than one phone.
            workspace_id (UUID | Unset): Workspace scope for a credential that can reach several. A
                workspace-bound API key may omit it.
            expires_in (int | Unset): Shortens the viewer link's life, in seconds (it is capped at six
                hours). The run's own end always shortens it further.
            halt_on_interruption (bool | Unset): Only with `prompt`, `code` or `direct`. What the task does when
                something covers the app. Defaults to `false`: while the address opens, a
                popup, an alert, a sheet, or the phone's passcode or Face ID
                prompt is backed out of once, by the close control the screen
                checker finds (on Android the Back key when it finds none), and
                one that does not close fails the task before the turn runs;
                during the turn, the passcode or Face ID prompt before an iPhone
                action is closed the same way. `true`: the open stops at the
                first one and the turn's action is refused at the prompt, with
                nothing pressed. The phone's passcode is never entered.
            fresh_launch (bool | Unset): How the address's app opens. Defaults to `false`: the app opens
                wherever it was left and the open backs out from there (an address
                with no path also moves the first screen to its top). `true`: the
                app is stopped and launched cold,
                so the open starts on its first screen with no backing out and no
                move to the top, then follows the path. When the phone cannot stop
                the app, or the stop fails or is refused, the open backs out as
                with `false`. A web address opens as before.
                Taken with or without `prompt`, `code` or `direct`, and only with
                `url`; a later turn on `POST /v1/interact/{id}` refuses it.
    """

    url: str | Unset = UNSET
    app: str | Unset = UNSET
    prompt: str | Unset = UNSET
    code: str | Unset = UNSET
    direct: (
        DirectFillRef
        | DirectFillSelector
        | DirectKey
        | DirectKeyCode
        | DirectOpenApp
        | DirectOpenUrl
        | DirectPlainAction
        | DirectSetClipboard
        | DirectStopApp
        | DirectSwipe
        | DirectTap
        | DirectTapDesc
        | DirectTapRef
        | DirectTapRes
        | DirectTapText
        | DirectTypeText
        | DirectWait
        | list[
            DirectFillRef
            | DirectFillSelector
            | DirectKey
            | DirectKeyCode
            | DirectOpenApp
            | DirectOpenUrl
            | DirectPlainAction
            | DirectSetClipboard
            | DirectStopApp
            | DirectSwipe
            | DirectTap
            | DirectTapDesc
            | DirectTapRef
            | DirectTapRes
            | DirectTapText
            | DirectTypeText
            | DirectWait
        ]
        | Unset
    ) = UNSET
    read: ReadMode | Unset = UNSET
    skill_language: SkillLanguage | Unset = UNSET
    formats: (
        list[InteractFormatType0 | InteractStartFormatType1 | ScrapeJsonFormat | ScrapeScreenshotFormat] | Unset
    ) = UNSET
    max_screens: int | Unset = UNSET
    device: str | Unset = UNSET
    workspace_id: UUID | Unset = UNSET
    expires_in: int | Unset = UNSET
    halt_on_interruption: bool | Unset = UNSET
    fresh_launch: bool | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.direct_fill_ref import DirectFillRef  # noqa: PLC0415
        from ..models.direct_fill_selector import DirectFillSelector  # noqa: PLC0415
        from ..models.direct_key import DirectKey  # noqa: PLC0415
        from ..models.direct_key_code import DirectKeyCode  # noqa: PLC0415
        from ..models.direct_open_app import DirectOpenApp  # noqa: PLC0415
        from ..models.direct_open_url import DirectOpenUrl  # noqa: PLC0415
        from ..models.direct_plain_action import DirectPlainAction  # noqa: PLC0415
        from ..models.direct_set_clipboard import DirectSetClipboard  # noqa: PLC0415
        from ..models.direct_stop_app import DirectStopApp  # noqa: PLC0415
        from ..models.direct_swipe import DirectSwipe  # noqa: PLC0415
        from ..models.direct_tap import DirectTap  # noqa: PLC0415
        from ..models.direct_tap_desc import DirectTapDesc  # noqa: PLC0415
        from ..models.direct_tap_ref import DirectTapRef  # noqa: PLC0415
        from ..models.direct_tap_res import DirectTapRes  # noqa: PLC0415
        from ..models.direct_tap_text import DirectTapText  # noqa: PLC0415
        from ..models.direct_type_text import DirectTypeText  # noqa: PLC0415
        from ..models.direct_wait import DirectWait  # noqa: PLC0415
        from ..models.scrape_json_format import ScrapeJsonFormat  # noqa: PLC0415
        from ..models.scrape_screenshot_format import ScrapeScreenshotFormat  # noqa: PLC0415

        url = self.url

        app = self.app

        prompt = self.prompt

        code = self.code

        direct: dict[str, Any] | list[dict[str, Any]] | Unset
        if isinstance(self.direct, Unset):
            direct = UNSET
        elif isinstance(self.direct, DirectTapRef):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectTapText):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectTapDesc):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectTapRes):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectTap):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectFillRef):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectFillSelector):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectSwipe):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectTypeText):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectKey):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectKeyCode):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectOpenApp):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectStopApp):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectWait):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectPlainAction):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectSetClipboard):
            direct = self.direct.to_dict()
        elif isinstance(self.direct, DirectOpenUrl):
            direct = self.direct.to_dict()
        else:
            direct = []
            for componentsschemas_interact_direct_type_1_item_data in self.direct:
                componentsschemas_interact_direct_type_1_item: dict[str, Any]
                if isinstance(componentsschemas_interact_direct_type_1_item_data, DirectTapRef):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectTapText):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectTapDesc):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectTapRes):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectTap):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectFillRef):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectFillSelector):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectSwipe):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectTypeText):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectKey):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectKeyCode):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectOpenApp):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectStopApp):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectWait):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectPlainAction):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                elif isinstance(componentsschemas_interact_direct_type_1_item_data, DirectSetClipboard):
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )
                else:
                    componentsschemas_interact_direct_type_1_item = (
                        componentsschemas_interact_direct_type_1_item_data.to_dict()
                    )

                direct.append(componentsschemas_interact_direct_type_1_item)

        read: str | Unset = UNSET
        if not isinstance(self.read, Unset):
            read = self.read.value

        skill_language: str | Unset = UNSET
        if not isinstance(self.skill_language, Unset):
            skill_language = self.skill_language.value

        formats: list[dict[str, Any] | str] | Unset = UNSET
        if not isinstance(self.formats, Unset):
            formats = []
            for formats_item_data in self.formats:
                formats_item: dict[str, Any] | str
                if isinstance(formats_item_data, InteractFormatType0):
                    formats_item = formats_item_data.value
                elif isinstance(formats_item_data, ScrapeScreenshotFormat):
                    formats_item = formats_item_data.to_dict()
                elif isinstance(formats_item_data, ScrapeJsonFormat):
                    formats_item = formats_item_data.to_dict()
                else:
                    formats_item = formats_item_data.value

                formats.append(formats_item)

        max_screens = self.max_screens

        device = self.device

        workspace_id: str | Unset = UNSET
        if not isinstance(self.workspace_id, Unset):
            workspace_id = str(self.workspace_id)

        expires_in = self.expires_in

        halt_on_interruption = self.halt_on_interruption

        fresh_launch = self.fresh_launch

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update({})
        if url is not UNSET:
            field_dict["url"] = url
        if app is not UNSET:
            field_dict["app"] = app
        if prompt is not UNSET:
            field_dict["prompt"] = prompt
        if code is not UNSET:
            field_dict["code"] = code
        if direct is not UNSET:
            field_dict["direct"] = direct
        if read is not UNSET:
            field_dict["read"] = read
        if skill_language is not UNSET:
            field_dict["skillLanguage"] = skill_language
        if formats is not UNSET:
            field_dict["formats"] = formats
        if max_screens is not UNSET:
            field_dict["maxScreens"] = max_screens
        if device is not UNSET:
            field_dict["device"] = device
        if workspace_id is not UNSET:
            field_dict["workspaceId"] = workspace_id
        if expires_in is not UNSET:
            field_dict["expiresIn"] = expires_in
        if halt_on_interruption is not UNSET:
            field_dict["haltOnInterruption"] = halt_on_interruption
        if fresh_launch is not UNSET:
            field_dict["freshLaunch"] = fresh_launch

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.direct_fill_ref import DirectFillRef  # noqa: PLC0415
        from ..models.direct_fill_selector import DirectFillSelector  # noqa: PLC0415
        from ..models.direct_key import DirectKey  # noqa: PLC0415
        from ..models.direct_key_code import DirectKeyCode  # noqa: PLC0415
        from ..models.direct_open_app import DirectOpenApp  # noqa: PLC0415
        from ..models.direct_open_url import DirectOpenUrl  # noqa: PLC0415
        from ..models.direct_plain_action import DirectPlainAction  # noqa: PLC0415
        from ..models.direct_set_clipboard import DirectSetClipboard  # noqa: PLC0415
        from ..models.direct_stop_app import DirectStopApp  # noqa: PLC0415
        from ..models.direct_swipe import DirectSwipe  # noqa: PLC0415
        from ..models.direct_tap import DirectTap  # noqa: PLC0415
        from ..models.direct_tap_desc import DirectTapDesc  # noqa: PLC0415
        from ..models.direct_tap_ref import DirectTapRef  # noqa: PLC0415
        from ..models.direct_tap_res import DirectTapRes  # noqa: PLC0415
        from ..models.direct_tap_text import DirectTapText  # noqa: PLC0415
        from ..models.direct_type_text import DirectTypeText  # noqa: PLC0415
        from ..models.direct_wait import DirectWait  # noqa: PLC0415
        from ..models.scrape_json_format import ScrapeJsonFormat  # noqa: PLC0415
        from ..models.scrape_screenshot_format import ScrapeScreenshotFormat  # noqa: PLC0415

        d = dict(src_dict)
        url = d.pop("url", UNSET)

        app = d.pop("app", UNSET)

        prompt = d.pop("prompt", UNSET)

        code = d.pop("code", UNSET)

        def _parse_direct(
            data: object,
        ) -> (
            DirectFillRef
            | DirectFillSelector
            | DirectKey
            | DirectKeyCode
            | DirectOpenApp
            | DirectOpenUrl
            | DirectPlainAction
            | DirectSetClipboard
            | DirectStopApp
            | DirectSwipe
            | DirectTap
            | DirectTapDesc
            | DirectTapRef
            | DirectTapRes
            | DirectTapText
            | DirectTypeText
            | DirectWait
            | list[
                DirectFillRef
                | DirectFillSelector
                | DirectKey
                | DirectKeyCode
                | DirectOpenApp
                | DirectOpenUrl
                | DirectPlainAction
                | DirectSetClipboard
                | DirectStopApp
                | DirectSwipe
                | DirectTap
                | DirectTapDesc
                | DirectTapRef
                | DirectTapRes
                | DirectTapText
                | DirectTypeText
                | DirectWait
            ]
            | Unset
        ):
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_0 = DirectTapRef.from_dict(data)

                return componentsschemas_direct_action_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_1 = DirectTapText.from_dict(data)

                return componentsschemas_direct_action_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_2 = DirectTapDesc.from_dict(data)

                return componentsschemas_direct_action_type_2
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_3 = DirectTapRes.from_dict(data)

                return componentsschemas_direct_action_type_3
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_4 = DirectTap.from_dict(data)

                return componentsschemas_direct_action_type_4
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_5 = DirectFillRef.from_dict(data)

                return componentsschemas_direct_action_type_5
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_6 = DirectFillSelector.from_dict(data)

                return componentsschemas_direct_action_type_6
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_7 = DirectSwipe.from_dict(data)

                return componentsschemas_direct_action_type_7
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_8 = DirectTypeText.from_dict(data)

                return componentsschemas_direct_action_type_8
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_9 = DirectKey.from_dict(data)

                return componentsschemas_direct_action_type_9
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_10 = DirectKeyCode.from_dict(data)

                return componentsschemas_direct_action_type_10
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_11 = DirectOpenApp.from_dict(data)

                return componentsschemas_direct_action_type_11
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_12 = DirectStopApp.from_dict(data)

                return componentsschemas_direct_action_type_12
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_13 = DirectWait.from_dict(data)

                return componentsschemas_direct_action_type_13
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_14 = DirectPlainAction.from_dict(data)

                return componentsschemas_direct_action_type_14
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_15 = DirectSetClipboard.from_dict(data)

                return componentsschemas_direct_action_type_15
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                componentsschemas_direct_action_type_16 = DirectOpenUrl.from_dict(data)

                return componentsschemas_direct_action_type_16
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, list):
                raise TypeError()
            componentsschemas_interact_direct_type_1 = []
            _componentsschemas_interact_direct_type_1 = data
            for componentsschemas_interact_direct_type_1_item_data in _componentsschemas_interact_direct_type_1:

                def _parse_componentsschemas_interact_direct_type_1_item(
                    data: object,
                ) -> (
                    DirectFillRef
                    | DirectFillSelector
                    | DirectKey
                    | DirectKeyCode
                    | DirectOpenApp
                    | DirectOpenUrl
                    | DirectPlainAction
                    | DirectSetClipboard
                    | DirectStopApp
                    | DirectSwipe
                    | DirectTap
                    | DirectTapDesc
                    | DirectTapRef
                    | DirectTapRes
                    | DirectTapText
                    | DirectTypeText
                    | DirectWait
                ):
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_0 = DirectTapRef.from_dict(data)

                        return componentsschemas_direct_action_type_0
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_1 = DirectTapText.from_dict(data)

                        return componentsschemas_direct_action_type_1
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_2 = DirectTapDesc.from_dict(data)

                        return componentsschemas_direct_action_type_2
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_3 = DirectTapRes.from_dict(data)

                        return componentsschemas_direct_action_type_3
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_4 = DirectTap.from_dict(data)

                        return componentsschemas_direct_action_type_4
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_5 = DirectFillRef.from_dict(data)

                        return componentsschemas_direct_action_type_5
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_6 = DirectFillSelector.from_dict(data)

                        return componentsschemas_direct_action_type_6
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_7 = DirectSwipe.from_dict(data)

                        return componentsschemas_direct_action_type_7
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_8 = DirectTypeText.from_dict(data)

                        return componentsschemas_direct_action_type_8
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_9 = DirectKey.from_dict(data)

                        return componentsschemas_direct_action_type_9
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_10 = DirectKeyCode.from_dict(data)

                        return componentsschemas_direct_action_type_10
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_11 = DirectOpenApp.from_dict(data)

                        return componentsschemas_direct_action_type_11
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_12 = DirectStopApp.from_dict(data)

                        return componentsschemas_direct_action_type_12
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_13 = DirectWait.from_dict(data)

                        return componentsschemas_direct_action_type_13
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_14 = DirectPlainAction.from_dict(data)

                        return componentsschemas_direct_action_type_14
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_direct_action_type_15 = DirectSetClipboard.from_dict(data)

                        return componentsschemas_direct_action_type_15
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    if not isinstance(data, dict):
                        raise TypeError()
                    componentsschemas_direct_action_type_16 = DirectOpenUrl.from_dict(data)

                    return componentsschemas_direct_action_type_16

                componentsschemas_interact_direct_type_1_item = _parse_componentsschemas_interact_direct_type_1_item(
                    componentsschemas_interact_direct_type_1_item_data
                )

                componentsschemas_interact_direct_type_1.append(componentsschemas_interact_direct_type_1_item)

            return componentsschemas_interact_direct_type_1

        direct = _parse_direct(d.pop("direct", UNSET))

        _read = d.pop("read", UNSET)
        read: ReadMode | Unset
        if isinstance(_read, Unset):
            read = UNSET
        else:
            read = ReadMode(_read)

        _skill_language = d.pop("skillLanguage", UNSET)
        skill_language: SkillLanguage | Unset
        if isinstance(_skill_language, Unset):
            skill_language = UNSET
        else:
            skill_language = SkillLanguage(_skill_language)

        _formats = d.pop("formats", UNSET)
        formats: (
            list[InteractFormatType0 | InteractStartFormatType1 | ScrapeJsonFormat | ScrapeScreenshotFormat] | Unset
        ) = UNSET
        if _formats is not UNSET:
            formats = []
            for formats_item_data in _formats:

                def _parse_formats_item(
                    data: object,
                ) -> InteractFormatType0 | InteractStartFormatType1 | ScrapeJsonFormat | ScrapeScreenshotFormat:
                    if isinstance(data, str) and data in InteractStartFormatType1._value2member_map_:
                        return InteractStartFormatType1(data)
                    try:
                        if not isinstance(data, str):
                            raise TypeError()
                        componentsschemas_interact_format_type_0 = InteractFormatType0(data)

                        return componentsschemas_interact_format_type_0
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_interact_format_type_1 = ScrapeScreenshotFormat.from_dict(data)

                        return componentsschemas_interact_format_type_1
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    try:
                        if not isinstance(data, dict):
                            raise TypeError()
                        componentsschemas_interact_format_type_2 = ScrapeJsonFormat.from_dict(data)

                        return componentsschemas_interact_format_type_2
                    except (TypeError, ValueError, AttributeError, KeyError):
                        pass
                    if not isinstance(data, str):
                        raise TypeError()
                    componentsschemas_interact_start_format_type_1 = InteractStartFormatType1(data)

                    return componentsschemas_interact_start_format_type_1

                formats_item = _parse_formats_item(formats_item_data)

                formats.append(formats_item)

        max_screens = d.pop("maxScreens", UNSET)

        device = d.pop("device", UNSET)

        _workspace_id = d.pop("workspaceId", UNSET)
        workspace_id: UUID | Unset
        if isinstance(_workspace_id, Unset):
            workspace_id = UNSET
        else:
            workspace_id = UUID(_workspace_id)

        expires_in = d.pop("expiresIn", UNSET)

        halt_on_interruption = d.pop("haltOnInterruption", UNSET)

        fresh_launch = d.pop("freshLaunch", UNSET)

        interact_start_input = cls(
            url=url,
            app=app,
            prompt=prompt,
            code=code,
            direct=direct,
            read=read,
            skill_language=skill_language,
            formats=formats,
            max_screens=max_screens,
            device=device,
            workspace_id=workspace_id,
            expires_in=expires_in,
            halt_on_interruption=halt_on_interruption,
            fresh_launch=fresh_launch,
        )

        interact_start_input.additional_properties = d
        return interact_start_input

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
