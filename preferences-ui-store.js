"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PreferencesUIStore = exports.PreferencesUIStoreTab = void 0;
const electron_1 = require("electron");
const underscore_1 = __importDefault(require("underscore"));
const mailspring_store_1 = __importDefault(require("mailspring-store"));
const workspace_store_1 = __importDefault(require("./workspace-store"));
const focused_perspective_store_1 = __importDefault(require("./focused-perspective-store"));
const Actions = __importStar(require("../actions"));
const MAIN_TAB_ITEM_ID = 'General';
class PreferencesUIStoreTab {
    constructor(opts) {
        this.tabId = opts.tabId;
        this.componentClassFn = opts.componentClassFn;
        this.displayName = opts.displayName;
        this.order = opts.order || Infinity;
    }
}
exports.PreferencesUIStoreTab = PreferencesUIStoreTab;
class _PreferencesUIStore extends mailspring_store_1.default {
    constructor() {
        super();
        this._tabs = [];
        this._selection = {
            tabId: null,
            accountId: null,
        };
        this._triggerDebounced = underscore_1.default.debounce(() => this.trigger(), 20);
        this.openPreferences = () => {
            electron_1.ipcRenderer.send('command', 'application:show-main-window');
            if (workspace_store_1.default.topSheet() !== workspace_store_1.default.Sheet.Preferences) {
                Actions.pushSheet(workspace_store_1.default.Sheet.Preferences);
            }
        };
        this.switchPreferencesTab = (tabId, options = {}) => {
            this._selection.tabId = tabId;
            if (options.accountId) {
                this._selection.accountId = options.accountId;
            }
            this.trigger();
        };
        this.registerPreferencesTab = (tabItem) => {
            this._tabs.push(tabItem);
            this._tabs.sort((a, b) => (a.order > b.order));
            if (tabItem.tabId === MAIN_TAB_ITEM_ID) {
                this._selection.tabId = tabItem.tabId;
            }
            this._triggerDebounced();
        };
        this.unregisterPreferencesTab = tabItemOrId => {
            this._tabs = this._tabs.filter(s => s.tabId !== tabItemOrId && s !== tabItemOrId);
            this._triggerDebounced();
        };
        const perspective = focused_perspective_store_1.default.current();
        this._selection = {
            tabId: null,
            accountId: perspective['account'] ? perspective['account'].id : null,
        };
        this.setupListeners();
    }
    get TabItem() {
        return PreferencesUIStoreTab;
    }
    setupListeners() {
        if (AppEnv.isMainWindow()) {
            this.listenTo(Actions.openPreferences, this.openPreferences);
            electron_1.ipcRenderer.on('open-preferences', this.openPreferences);
            this.listenTo(Actions.switchPreferencesTab, this.switchPreferencesTab);
        }
        AppEnv.commands.add(document.body, 'core:show-keybindings', () => {
            Actions.openPreferences();
            Actions.switchPreferencesTab('Shortcuts');
        });
    }
    tabs() {
        return this._tabs;
    }
    selection() {
        return this._selection;
    }
}
exports.PreferencesUIStore = new _PreferencesUIStore();
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoicHJlZmVyZW5jZXMtdWktc3RvcmUuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJmaWxlOi8vL3Zhci9mb2xkZXJzL3RiL3kzNjh4cF94MTBzM3R5MWJfbXRsNW14cjAwMDBnbi9UL255bGFzLWJ1aWxkL2VsZWN0cm9uLXBhY2thZ2VyL3RtcC1BU2xWNUcvRWxlY3Ryb24uYXBwL0NvbnRlbnRzL1Jlc291cmNlcy9hcHAvc3JjL2ZsdXgvc3RvcmVzL3ByZWZlcmVuY2VzLXVpLXN0b3JlLnRzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiI7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7OztBQUFBLHVDQUF1QztBQUN2Qyw0REFBMkI7QUFDM0Isd0VBQStDO0FBQy9DLHdFQUErQztBQUMvQyw0RkFBa0U7QUFDbEUsb0RBQXNDO0FBRXRDLE1BQU0sZ0JBQWdCLEdBQUcsU0FBUyxDQUFDO0FBRW5DLE1BQWEscUJBQXFCO0lBTWhDLFlBQVksSUFLWDtRQUNDLElBQUksQ0FBQyxLQUFLLEdBQUcsSUFBSSxDQUFDLEtBQUssQ0FBQztRQUN4QixJQUFJLENBQUMsZ0JBQWdCLEdBQUcsSUFBSSxDQUFDLGdCQUFnQixDQUFDO1FBQzlDLElBQUksQ0FBQyxXQUFXLEdBQUcsSUFBSSxDQUFDLFdBQVcsQ0FBQztRQUNwQyxJQUFJLENBQUMsS0FBSyxHQUFHLElBQUksQ0FBQyxLQUFLLElBQUksUUFBUSxDQUFDO0lBQ3RDLENBQUM7Q0FDRjtBQWpCRCxzREFpQkM7QUFFRCxNQUFNLG1CQUFvQixTQUFRLDBCQUFlO0lBTy9DO1FBQ0UsS0FBSyxFQUFFLENBQUM7UUFQVixVQUFLLEdBQTRCLEVBQUUsQ0FBQztRQUNwQyxlQUFVLEdBQUc7WUFDWCxLQUFLLEVBQUUsSUFBSTtZQUNYLFNBQVMsRUFBRSxJQUFJO1NBQ2hCLENBQUM7UUFrQkYsc0JBQWlCLEdBQUcsb0JBQUMsQ0FBQyxRQUFRLENBQUMsR0FBRyxFQUFFLENBQUMsSUFBSSxDQUFDLE9BQU8sRUFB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