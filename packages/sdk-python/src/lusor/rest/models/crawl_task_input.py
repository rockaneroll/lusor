from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast
from uuid import UUID

from attrs import define as _attrs_define

from ..models.crawl_task_input_resume import CrawlTaskInputResume
from ..models.page_read_mode import PageReadMode
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.crawl_scrape_options import CrawlScrapeOptions


T = TypeVar("T", bound="CrawlTaskInput")


@_attrs_define
class CrawlTaskInput:
    """
    Attributes:
        url (str): The page to start at: an `app://<app>/<path>` address, as
            `POST /v1/scrape` takes it (`app://settings/general`).
        limit (int | Unset): The most pages to return, the start page included. Defaults to 10. There is no maximum.
        max_discovery_depth (int | Unset): How many steps from the start page to open pages, a row or a
            tab being one step. Defaults to 2: the pages the start page's
            rows and its app's tabs open, and the pages each tab's rows
            open. 1 stops before the tabs' rows; 0 reads the start page
            only.
        halt_on_interruption (bool | Unset): What the crawl does when something covers the app: a popup, an
            alert, a sheet, or the phone's passcode or Face ID prompt.
            Defaults to `false`: it backs out once, pressing the close
            control the screen checker finds (on Android the Back key when
            it finds none), checks the screen is clear, notes it in the next
            page's `warning`, and goes on; one that does not close stops the
            crawl with an error that names it. `true`: the crawl stops at
            the first one, and nothing on it is pressed. The phone's
            passcode is never entered.
        fresh_launch (bool | Unset): How the address's app opens. Defaults to `false`: the app opens
            wherever it was left and the open backs out from there (an address
            with no path also moves the first screen to its top). `true`: the
            app is stopped and launched cold,
            so the open starts on its first screen with no backing out and no
            move to the top, then follows the path. When the phone cannot stop
            the app, or the stop fails or is refused, the open backs out as
            with `false`. The crawl still proves its list's top before it
            opens a row.
        include_paths (list[str] | Unset): Regular expressions matched against the path of the address a
            row or tab would have (`/general/about` of
            `app://settings/general/about`).
            When given, only a row or tab whose path matches one is opened.
            The start page is always read.
        exclude_paths (list[str] | Unset): Regular expressions matched against the path of the address a
            row or tab would have. A row or
            tab whose path matches one is not opened and not returned:
            `["shut-down", "transfer-or-reset.*"]` keeps a Settings crawl
            off those rows.
        continue_from (str | Unset): Resume the crawl that returned this row handle: its `stoppedAt.handle`,
            or a page's `metadata.handle`
            (`app://settings~at(13)after(personal-hotspot)before(control-centre)`).
            `url` must be that crawl's.
        resume (CrawlTaskInputResume | Unset): How `continueFrom` resumes. Defaults to `continue`: from the
            screen as it is, after proving the same app, the list with
            nothing over it, the screen's rows at the stop's place and the
            stop's frame; anything unproven fails `continue_unproven` with
            nothing tapped. `startOver`: open the address and walk the list
            again from its proven top, opening nothing above the handle's
            row. `goto`: open the address and move to the handle's row.
        scrape_options (CrawlScrapeOptions | Unset): What each page returns.
        read (PageReadMode | Unset): How a scrape or crawl reads the phone. Without it a scrape or crawl
            reads `hybrid`, the default. With `hybrid`, each page is read from
            the accessibility tree, with the screen picture checking it and
            judging where the page ends, and a crawl's walk reads rows, the
            list's edges and Back from the tree, with the picture checking each
            open and each Back. An app that breaks when its tree is read is read
            and walked on the picture. With `screen` (beta), pages are read and
            lists walked from the screenshot alone: faster and cheaper, but it
            cannot see rows or labels the picture does not show. `tree` is
            refused on these calls with a `400 bad_request`, because the picture
            judges where each page ends.
        device (str | Unset): The id of the phone to run on. Pass it when the workspace has
            more than one phone.
        workspace_id (UUID | Unset): Workspace scope for a credential that can reach several. A
            workspace-bound API key may omit it.
        expires_in (int | Unset): Shortens the viewer link's life, in seconds (it is capped at six
            hours). The run's own end always shortens it further.
        callback_url (str | Unset): Optional HTTPS URL to receive a signed POST webhook when this run
            completes or fails. Must use `https://`, contain no credentials or
            whitespace, and target a public host. Signed with the workspace's
            run webhook signing secret (`lusor-signature` header).
    """

    url: str
    limit: int | Unset = UNSET
    max_discovery_depth: int | Unset = UNSET
    halt_on_interruption: bool | Unset = UNSET
    fresh_launch: bool | Unset = UNSET
    include_paths: list[str] | Unset = UNSET
    exclude_paths: list[str] | Unset = UNSET
    continue_from: str | Unset = UNSET
    resume: CrawlTaskInputResume | Unset = UNSET
    scrape_options: CrawlScrapeOptions | Unset = UNSET
    read: PageReadMode | Unset = UNSET
    device: str | Unset = UNSET
    workspace_id: UUID | Unset = UNSET
    expires_in: int | Unset = UNSET
    callback_url: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        url = self.url

        limit = self.limit

        max_discovery_depth = self.max_discovery_depth

        halt_on_interruption = self.halt_on_interruption

        fresh_launch = self.fresh_launch

        include_paths: list[str] | Unset = UNSET
        if not isinstance(self.include_paths, Unset):
            include_paths = self.include_paths

        exclude_paths: list[str] | Unset = UNSET
        if not isinstance(self.exclude_paths, Unset):
            exclude_paths = self.exclude_paths

        continue_from = self.continue_from

        resume: str | Unset = UNSET
        if not isinstance(self.resume, Unset):
            resume = self.resume.value

        scrape_options: dict[str, Any] | Unset = UNSET
        if not isinstance(self.scrape_options, Unset):
            scrape_options = self.scrape_options.to_dict()

        read: str | Unset = UNSET
        if not isinstance(self.read, Unset):
            read = self.read.value

        device = self.device

        workspace_id: str | Unset = UNSET
        if not isinstance(self.workspace_id, Unset):
            workspace_id = str(self.workspace_id)

        expires_in = self.expires_in

        callback_url = self.callback_url

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "url": url,
            }
        )
        if limit is not UNSET:
            field_dict["limit"] = limit
        if max_discovery_depth is not UNSET:
            field_dict["maxDiscoveryDepth"] = max_discovery_depth
        if halt_on_interruption is not UNSET:
            field_dict["haltOnInterruption"] = halt_on_interruption
        if fresh_launch is not UNSET:
            field_dict["freshLaunch"] = fresh_launch
        if include_paths is not UNSET:
            field_dict["includePaths"] = include_paths
        if exclude_paths is not UNSET:
            field_dict["excludePaths"] = exclude_paths
        if continue_from is not UNSET:
            field_dict["continueFrom"] = continue_from
        if resume is not UNSET:
            field_dict["resume"] = resume
        if scrape_options is not UNSET:
            field_dict["scrapeOptions"] = scrape_options
        if read is not UNSET:
            field_dict["read"] = read
        if device is not UNSET:
            field_dict["device"] = device
        if workspace_id is not UNSET:
            field_dict["workspaceId"] = workspace_id
        if expires_in is not UNSET:
            field_dict["expiresIn"] = expires_in
        if callback_url is not UNSET:
            field_dict["callbackUrl"] = callback_url

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.crawl_scrape_options import CrawlScrapeOptions  # noqa: PLC0415

        d = dict(src_dict)
        url = d.pop("url")

        limit = d.pop("limit", UNSET)

        max_discovery_depth = d.pop("maxDiscoveryDepth", UNSET)

        halt_on_interruption = d.pop("haltOnInterruption", UNSET)

        fresh_launch = d.pop("freshLaunch", UNSET)

        include_paths = cast(list[str], d.pop("includePaths", UNSET))

        exclude_paths = cast(list[str], d.pop("excludePaths", UNSET))

        continue_from = d.pop("continueFrom", UNSET)

        _resume = d.pop("resume", UNSET)
        resume: CrawlTaskInputResume | Unset
        if isinstance(_resume, Unset):
            resume = UNSET
        else:
            resume = CrawlTaskInputResume(_resume)

        _scrape_options = d.pop("scrapeOptions", UNSET)
        scrape_options: CrawlScrapeOptions | Unset
        if isinstance(_scrape_options, Unset):
            scrape_options = UNSET
        else:
            scrape_options = CrawlScrapeOptions.from_dict(_scrape_options)

        _read = d.pop("read", UNSET)
        read: PageReadMode | Unset
        if isinstance(_read, Unset):
            read = UNSET
        else:
            read = PageReadMode(_read)

        device = d.pop("device", UNSET)

        _workspace_id = d.pop("workspaceId", UNSET)
        workspace_id: UUID | Unset
        if isinstance(_workspace_id, Unset):
            workspace_id = UNSET
        else:
            workspace_id = UUID(_workspace_id)

        expires_in = d.pop("expiresIn", UNSET)

        callback_url = d.pop("callbackUrl", UNSET)

        crawl_task_input = cls(
            url=url,
            limit=limit,
            max_discovery_depth=max_discovery_depth,
            halt_on_interruption=halt_on_interruption,
            fresh_launch=fresh_launch,
            include_paths=include_paths,
            exclude_paths=exclude_paths,
            continue_from=continue_from,
            resume=resume,
            scrape_options=scrape_options,
            read=read,
            device=device,
            workspace_id=workspace_id,
            expires_in=expires_in,
            callback_url=callback_url,
        )

        return crawl_task_input
